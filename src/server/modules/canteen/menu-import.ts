// 员工食堂 · 后台「导入一周菜单」（店主 2026-12-12，docs/CANTEEN.md 第 7.1 节）：厨房每周发的员工餐菜单表（.xls / .xlsx / CSV）
// 在后台「柚子饭堂 → 菜单」先预览、再导入，一次写好一周每天每餐的菜单（读表的规矩在 menu-sheet.ts）。
//
// 写法与手机上改菜单（menus.ts 的 saveMenu）同一套数据：
//   · 没有的那一餐新建；已经有的换成表里的菜与备注（版本号加一：手机上正开着旧版本的，保存时提示「菜单刚被别人改过」）；
//     和表里一模一样的不动。表里没写的那几餐不碰。
//   · 同名的菜留着原来的编号、表情与标签（辣、素、新、招牌）：赞跟着编号走，重新导入不丢赞；新菜按菜名带出表情。
//   · 导入后直接发布（员工马上看得到）或者存成草稿（在员工小程序「厨房」里看过再发布），预览上选；草稿会把已发布的那几餐撤回成草稿。
//   · 能导的日子与手机上改菜单一样：往前 7 天、往后 30 天，超出的那几餐在预览上写「不导」。
//   · 经办人记系统账号（updated_by_staff，迁移 676），菜单页、厨房页写这个人的名字；之后手机上再保存，记回饭卡。
//
// 不带操作编号（与商品库导入一样是配置类的写入，不动钱、不动单据）：导入带回预览算出的摘要（planHash，含每一餐要做什么、
// 原来那一份的编号与版本号、备注、发布还是草稿）。预览以后菜单被改过、换了文件、改了选项，摘要对不上，拒绝（IMPORT_CHANGED）；
// 已经生效的原样再提一次：每一餐都已经是表里的样子，回「没有要改的」（nothingToDo），不重复写、不报错。
//
// 加锁（docs/LOCKING.md「员工食堂」）：导入的咨询锁（两次导入排队）→ 这几天这几餐已有的菜单行（按日子、餐次 FOR UPDATE）
// → 新建的按同样的顺序插入，「哪天哪餐」唯一约束兜底（预览以后手机上刚新建了那一餐的，整笔回滚、请重新预览）。
// 手机上的保存只锁自己那一行、不拿这把咨询锁，不成环。事务里没有对外调用。

import { createHash, randomInt } from 'node:crypto';
import { z } from 'zod';
import { businessDateOf } from '@shared/business-date';
import {
  MEAL_LABELS,
  MEALS,
  MENU_EDIT_AHEAD_DAYS,
  MENU_EDIT_BACK_DAYS,
  suggestDishEmoji,
  type Dish,
  type Meal,
  type MenuImportItem,
  type MenuImportPreview,
  type MenuImportResult,
  type MenuImportStatus,
} from '@shared/canteen';
import type { Db, Sql } from '../../db';
import { readSnapshot } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { OpContext } from '../../lib/context';
import { conflict } from '../../lib/errors';
import { withTx } from '../../lib/tx';
import { parse } from '../../lib/validate';
import { dayText, parseMenuFile, type MenuWeek } from './menu-sheet';
import { loadCanteenSettings } from './settings';

const DATE = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD')
  .refine((d) => !Number.isNaN(Date.parse(d)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d, '日期不对');

const FileInput = z
  .object({
    fileName: z.string('请选择文件').trim().min(1, '请选择文件').max(200, '文件名太长'),
    csv: z.string().max(1_000_000, '文件太大：一周的菜单表用不了这么大').optional(),
    xlsxBase64: z.string().max(4_000_000, '文件太大：一周的菜单表用不了这么大').optional(),
    /** 页面上选的第一天（表里认不出是哪一周、或认错了的时候选）；不给就按表里写的 */
    firstDate: DATE.optional(),
    publish: z.boolean('请选导入后直接发布还是存成草稿'),
  })
  .refine((f) => (f.csv === undefined) !== (f.xlsxBase64 === undefined), '请选择一个 Excel 或 CSV 文件');
const ApplyInput = FileInput.and(z.object({ planHash: z.string('请先预览').regex(/^[0-9a-f]{64}$/, '请先预览') }));

interface Existing {
  id: number;
  date: string;
  meal: Meal;
  dishes: Dish[];
  note: string;
  published: boolean;
  version: number;
  updatedByName: string | null;
}

const keyOf = (date: string, meal: Meal) => `${date}|${meal}`;

/** 表里这几天这几餐已经有的菜单；lock 时按日子、餐次的顺序锁上 */
async function existingMenus(db: Db, week: MenuWeek, lock: boolean): Promise<Map<string, Existing>> {
  const rows = await db<Existing[]>`
    SELECT m.id, to_char(m.menu_date, 'YYYY-MM-DD') AS date, m.meal, m.dishes, m.note, m.published, m.version,
           coalesce(e.name, s.display_name) AS updated_by_name
    FROM canteen_menus m LEFT JOIN canteen_employees e ON e.id = m.updated_by LEFT JOIN staff s ON s.id = m.updated_by_staff
    WHERE m.menu_date BETWEEN ${week.days[0]!} AND ${week.days[week.days.length - 1]!} AND m.meal = ANY(${week.meals as string[]}::text[])
    ORDER BY m.menu_date, array_position(${MEALS as unknown as string[]}::text[], m.meal)
    ${lock ? db`FOR UPDATE OF m` : db``}`;
  return new Map(rows.map((r) => [keyOf(r.date, r.meal), r]));
}

/** 这几份菜单上每道菜（按编号）有几个赞，含已经换掉的菜（新菜的编号避开它们，旧赞不会落到新菜上） */
async function likesOf(db: Db, ids: number[]): Promise<Map<number, Map<string, number>>> {
  const out = new Map<number, Map<string, number>>();
  if (!ids.length) return out;
  const rows = await db<{ menuId: number; dishId: string; n: number }[]>`
    SELECT menu_id, dish_id, count(*)::int AS n FROM canteen_likes WHERE menu_id = ANY(${ids}) GROUP BY menu_id, dish_id`;
  for (const r of rows) {
    let m = out.get(r.menuId);
    if (!m) out.set(r.menuId, (m = new Map()));
    m.set(r.dishId, r.n);
  }
  return out;
}

const daysFrom = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

interface Plan {
  items: MenuImportItem[];
  counts: Record<MenuImportStatus, number>;
  hash: string;
}

function planOf(week: MenuWeek, existing: Map<string, Existing>, likes: Map<number, Map<string, number>>, publish: boolean, today: string): Plan {
  const items: MenuImportItem[] = week.menus.map((m) => {
    const cur = existing.get(keyOf(m.date, m.meal)) ?? null;
    const names = m.dishes.map((d) => d.name);
    const offset = daysFrom(today, m.date);
    let status: MenuImportStatus;
    let reason: string | null = null;
    if (offset < -MENU_EDIT_BACK_DAYS || offset > MENU_EDIT_AHEAD_DAYS) {
      status = 'skip';
      reason = `只能导入往前 ${MENU_EDIT_BACK_DAYS} 天到往后 ${MENU_EDIT_AHEAD_DAYS} 天的菜单`;
    } else if (!names.length) {
      // 认表时已经不收空的一餐，这里再挡一道：不新建空菜单、不把原来那一份换成空的（同手机上保存的 MENU_EMPTY）
      status = 'skip';
      reason = '这一餐没有能导入的菜';
    } else if (!cur) status = 'create';
    else if (
      sameList(
        cur.dishes.map((d) => d.name),
        names,
      ) &&
      cur.note === week.note &&
      cur.published === publish
    )
      status = 'same';
    else status = 'update';
    const kept = new Set(names);
    const lostLikes = cur ? cur.dishes.filter((d) => !kept.has(d.name)).reduce((n, d) => n + (likes.get(cur.id)?.get(d.id) ?? 0), 0) : 0;
    return {
      date: m.date,
      meal: m.meal,
      dishes: m.dishes,
      status,
      before: cur ? { dishes: cur.dishes.map((d) => d.name), note: cur.note, published: cur.published, updatedByName: cur.updatedByName, lostLikes } : null,
      reason,
    };
  });
  const counts: Record<MenuImportStatus, number> = { create: 0, update: 0, same: 0, skip: 0 };
  for (const i of items) counts[i.status] += 1;
  const hash = createHash('sha256')
    .update(
      JSON.stringify([
        week.firstDate,
        publish,
        week.note,
        items.map((i) => {
          const cur = existing.get(keyOf(i.date, i.meal));
          return [i.date, i.meal, i.status, i.dishes.map((d) => d.name), cur?.id ?? null, cur?.version ?? null];
        }),
      ]),
    )
    .digest('hex');
  return { items, counts, hash };
}

/** 设置里没开的餐次：导进去也看不到，预览上提醒一句 */
async function closedMealIssues(db: Db, week: MenuWeek) {
  const open = new Set((await loadCanteenSettings(db)).meals.filter((w) => w.enabled).map((w) => w.meal));
  return week.meals.filter((m) => !open.has(m)).map((m) => ({ row: null, message: `「设置」里没开${MEAL_LABELS[m]}：导进去以后员工小程序和这里的菜单页都看不到，要用先在「设置」里打开` }));
}

export async function previewMenuImport(sql: Sql, raw: unknown, timeZone: string): Promise<MenuImportPreview> {
  const input = parse(FileInput, raw);
  const week = parseMenuFile(input, { timeZone, firstDate: input.firstDate });
  const today = businessDateOf(new Date(), timeZone, 0);
  return readSnapshot(sql, async (tx) => {
    const existing = await existingMenus(tx, week, false);
    const plan = planOf(
      week,
      existing,
      await likesOf(
        tx,
        [...existing.values()].map((e) => e.id),
      ),
      input.publish,
      today,
    );
    return {
      firstDate: week.firstDate,
      dateSource: week.dateSource,
      days: week.days,
      meals: week.meals,
      note: week.note,
      publish: input.publish,
      items: plan.items,
      issues: [...week.issues, ...(await closedMealIssues(tx, week))],
      counts: plan.counts,
      planHash: plan.hash,
    };
  });
}

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const newDishId = (taken: Set<string>) => {
  for (;;) {
    let id = '';
    for (let i = 0; i < 8; i++) id += ID_CHARS[randomInt(ID_CHARS.length)];
    if (!taken.has(id)) {
      taken.add(id);
      return id;
    }
  }
};

/** 表里的菜 → 存的菜：同名的沿用原来的编号、表情、标签（赞跟着编号），新菜取一个这份菜单没用过的编号 */
function dishesFor(names: string[], cur: Existing | null, likedIds: Iterable<string>): Dish[] {
  const pool = new Map<string, Dish[]>();
  for (const d of cur?.dishes ?? []) pool.set(d.name, [...(pool.get(d.name) ?? []), d]);
  const taken = new Set([...(cur?.dishes ?? []).map((d) => d.id), ...likedIds]);
  return names.map((name) => {
    const old = pool.get(name)?.shift();
    return old ? { ...old, name } : { id: newDishId(taken), name, emoji: suggestDishEmoji(name), tags: [] };
  });
}

export async function applyMenuImport(sql: Sql, raw: unknown, ctx: OpContext, timeZone: string): Promise<MenuImportResult> {
  const input = parse(ApplyInput, raw);
  const week = parseMenuFile(input, { timeZone, firstDate: input.firstDate });
  const today = businessDateOf(new Date(), timeZone, 0);
  return withTx(sql, async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('yuzu.canteen_menu_import', 0))`;
    const existing = await existingMenus(tx, week, true);
    const likes = await likesOf(
      tx,
      [...existing.values()].map((e) => e.id),
    );
    const plan = planOf(week, existing, likes, input.publish, today);
    const todo = plan.items.filter((i) => i.status === 'create' || i.status === 'update');
    // 每一餐都已经是表里的样子（之前那一次已经生效、原样重提，或者本来就一样）：不写、不报错
    if (!todo.length) return { firstDate: week.firstDate, counts: plan.counts, nothingToDo: true };
    if (plan.hash !== input.planHash) throw conflict('IMPORT_CHANGED', '预览以后这几天的菜单被改过（或者换了文件、改了选项）：请重新预览再导入');

    const staffId = ctx.actor.id;
    for (const item of todo) {
      const cur = existing.get(keyOf(item.date, item.meal)) ?? null;
      const dishes = dishesFor(
        item.dishes.map((d) => d.name),
        cur,
        cur ? (likes.get(cur.id)?.keys() ?? []) : [],
      );
      if (!cur) {
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO canteen_menus (menu_date, meal, dishes, note, published, published_at, updated_by, updated_by_staff)
          VALUES (${item.date}, ${item.meal}, ${tx.json(dishes as never)}, ${week.note}, ${input.publish}, ${input.publish ? new Date() : null}, NULL, ${staffId})
          ON CONFLICT (menu_date, meal) DO NOTHING RETURNING id`;
        if (!row) throw conflict('IMPORT_CHANGED', `${dayText(item.date)}${MEAL_LABELS[item.meal]}刚被别人在手机上新建了：请重新预览再导入`);
      } else {
        await tx`
          UPDATE canteen_menus SET dishes = ${tx.json(dishes as never)}, note = ${week.note}, published = ${input.publish},
                 published_at = CASE WHEN ${input.publish} AND NOT published THEN now() WHEN NOT ${input.publish} THEN NULL ELSE published_at END,
                 version = version + 1, last_client_key = NULL, updated_by = NULL, updated_by_staff = ${staffId}, updated_at = now()
          WHERE id = ${cur.id}`;
      }
    }
    const list = (s: MenuImportStatus) => plan.items.filter((i) => i.status === s).map((i) => `${i.date} ${MEAL_LABELS[i.meal]}`);
    await writeAudit(tx, {
      staffId,
      action: 'canteen_menu_import',
      targetType: 'canteen_menu',
      detail: { fileName: input.fileName, sheet: week.sheet, firstDate: week.firstDate, publish: input.publish, created: list('create'), updated: list('update'), skipped: list('skip') },
      ip: ctx.ip,
    });
    return { firstDate: week.firstDate, counts: plan.counts, nothingToDo: false };
  });
}
