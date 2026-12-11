// 8.2.20 休闲娱乐（docs/V82220_LEISURE.md；走场「网吧、桌球等独立收费；价目表一键导入；网吧刷手牌开机计时」）。
//   · 计时就是「开单即占用」（usages.ts）：刷手牌开单 = 开始计时，结束 = 按时长挂到手牌账单（各业态自己的收银项目，部门是「娱乐」，单独收）；
//   · 这里只做「按价目表一键建」：生效中的价目表「娱乐价格」里按时长收费的几行（39/2h，加钟/19.9，台数 20）
//     → 业态加进开单即占用与休闲娱乐页、计费设成「基础价含时长 + 加钟」、按台数在台账里建台位（NB01…）。已有的不重复建。
// 加锁：规则设置的锁（saveRuleSetting）→ 空间台账的锁（lockLedger）→ 楼层一行（共享锁）。
// 店主 2026-12-11：价目表切换生效以后自动做一遍（syncLeisureTables）——导入的「娱乐价格」（台球、PS5……）在房态「休闲娱乐 → 台位」里出来，
// 不用再去点「按价目表一键建」；切换生效的事务提交以后另起一个事务，锁序与一键建相同。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { leisureCode, leisurePrefix, type LeisurePlan, type LeisurePlanRow, type LeisureSetupResult, type LeisureSyncResult } from '@shared/leisure';
import { can } from '@shared/permissions';
import { priceNameKey } from '@shared/price-catalog';
import { isTechnicianBusinessType, ROOM_BUSINESS_TYPE, SPACE_CODE_RE } from '@shared/spaces';
import { MAX_USAGE_MIN_MINUTES, USAGE_STEP_OPTIONS, type UsagePricing, type UsageRules } from '@shared/usages';
import type { Db, Tx } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { AppError, badRequest, conflict, notFound } from '../lib/errors';
import { saveRuleSetting } from '../lib/rule-settings';
import { currentStoreId } from '../lib/store-context';
import { parse } from '../lib/validate';
import { activePriceCatalog } from './price-catalog/index';
import { lockLedger } from './spaces';
import { assertNewTableTypes } from './table-types';
import { loadUsageRules } from './usages';

const MAX_NAME = 8;

/** 生效中的价目表里按时长收费的娱乐 → 建台位与计费的计划 */
export async function leisurePlan(db: Db | Tx): Promise<LeisurePlan> {
  const catalog = await activePriceCatalog(db);
  const floors = await db<{ id: number; code: string; name: string }[]>`
    SELECT id, code, name FROM floors WHERE active AND store_id = ${currentStoreId()} ORDER BY sort_order, code`;
  const entries = catalog.entries.filter((e) => e.sheet === 'entertainment' && e.kind === 'entertainment' && e.durationMinutes !== null && e.priceCents !== null);
  const links = entries.length
    ? await db<{ entryKey: string; itemId: number; name: string; active: boolean }[]>`
        SELECT l.entry_key, l.item_id, i.name, i.active FROM price_catalog_links l JOIN service_items i ON i.id = l.item_id
        WHERE l.store_id = ${currentStoreId()} AND l.entry_key IN ${db(entries.map((e) => priceNameKey(e)))}`
    : [];
  const linkOf = new Map(links.map((l) => [l.entryKey, l]));
  const counts = await db<{ businessType: string; n: number }[]>`
    SELECT business_type, count(*)::int AS n FROM spaces WHERE active AND store_id = ${currentStoreId()} GROUP BY business_type`;
  const countOf = new Map(counts.map((c) => [c.businessType, Number(c.n)]));
  const rows = entries.map((e, i): LeisurePlanRow => {
    const name = e.name.replace(/\s+/g, '').slice(0, MAX_NAME);
    const link = linkOf.get(priceNameKey(e));
    const minMinutes = e.durationMinutes!;
    const stepMinutes = e.extraMinutes ?? 60;
    const extraGuessed = e.extraPriceCents === null;
    const extraPrice = e.extraPriceCents ?? Math.max(1, Math.round((e.priceCents! * stepMinutes) / Math.max(1, minMinutes)));
    let problem: string | null = null;
    if (!link) problem = '价目表这一行还没对接收银项目（先到「全品类价目表」切换生效一次）';
    else if (!link.active) problem = `收银项目「${link.name}」已停用`;
    else if (minMinutes > MAX_USAGE_MIN_MINUTES) problem = `基础价含的时长超过 ${MAX_USAGE_MIN_MINUTES / 60} 小时，请在后台按小时价手动设`;
    else if (!(USAGE_STEP_OPTIONS as readonly number[]).includes(stepMinutes)) problem = `加钟每 ${stepMinutes} 分钟不在可选的计费单位里`;
    else if (name === ROOM_BUSINESS_TYPE || isTechnicianBusinessType(name)) problem = `「${name}」不能当开单即占用的业态`;
    return {
      name,
      itemId: link ? Number(link.itemId) : null,
      itemName: link?.name ?? null,
      basePrice: e.priceCents!,
      minMinutes,
      extraPrice,
      stepMinutes,
      extraGuessed,
      units: e.roomNumbers.length || (e.unitsCount ?? 0),
      codes: e.roomNumbers,
      existing: countOf.get(name) ?? 0,
      prefix: leisurePrefix(name, i),
      problem,
    };
  });
  // 8.2.20（Codex 审查）：截到 8 个字以后同名的几行（「电竞标准单人机位A / B」）分不开，都标出来不让建，请先在价目表里改名
  const seen = new Map<string, number>();
  for (const r of rows) seen.set(r.name, (seen.get(r.name) ?? 0) + 1);
  for (const r of rows) {
    if ((seen.get(r.name) ?? 0) > 1 && !r.problem) r.problem = `价目表里有几行截到 ${MAX_NAME} 个字后都叫「${r.name}」，分不开；请先在价目表里把名字改得前 ${MAX_NAME} 个字不一样`;
  }
  return { catalogTitle: catalog.set?.title ?? null, floors: floors.map((f) => ({ ...f, id: Number(f.id) })), rows };
}

const SetupInput = z.object({
  floorId: z.number('请选择台位建在哪一层').int().positive('请选择台位建在哪一层'),
  types: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(MAX_NAME),
        prefix: z
          .string('请填写编码前缀')
          .trim()
          .toUpperCase()
          .regex(/^[A-Z][0-9A-Z]{0,5}$/, '编码前缀是大写字母开头、最多 6 位的字母或数字'),
      }),
      '请选择要建的娱乐',
    )
    .min(1, '请至少选一种娱乐')
    .max(20),
});

/** 按价目表一键建：业态、计费、台位（已有的不重复建） */
export async function setupLeisure(deps: Deps, raw: unknown, ctx: OpContext): Promise<LeisureSetupResult> {
  const input = parse(SetupInput, raw);
  if (new Set(input.types.map((t) => t.prefix)).size !== input.types.length) throw badRequest('几种娱乐的编码前缀不能一样');
  const result: LeisureSetupResult = { types: [], created: [], skipped: [] };
  await saveRuleSetting<UsageRules>(
    deps.sql,
    'usage_rules',
    loadUsageRules,
    async (cur, tx) => {
      await lockLedger(tx);
      const [floor] = await tx<{ code: string; active: boolean }[]>`SELECT code, active FROM floors WHERE id = ${input.floorId} AND store_id = ${currentStoreId()} FOR SHARE`;
      if (!floor) throw notFound('楼层不存在，请刷新后重试');
      if (!floor.active) throw conflict('FLOOR_INACTIVE', `楼层 ${floor.code} 已停用`);
      const plan = await leisurePlan(tx);
      // 一种业态只能是房间或台位（店主 2026-12-10）：新设成台位的不能还在房型里，与房态房型树「台位」同一条核对
      await assertNewTableTypes(
        tx,
        input.types.map((t) => t.name).filter((n) => !(cur.leisureTypes ?? []).includes(n)),
      );
      const next: UsageRules = { businessTypes: [...cur.businessTypes], pricing: { ...cur.pricing }, leisureTypes: [...(cur.leisureTypes ?? [])] };
      for (const t of input.types) {
        const row = plan.rows.find((r) => r.name === t.name);
        if (!row) throw conflict('LEISURE_NOT_IN_CATALOG', `生效中的价目表里没有按时长收费的「${t.name}」，请刷新`);
        if (row.problem || row.itemId === null) throw conflict('LEISURE_NOT_READY', `「${t.name}」：${row.problem ?? '没对接收银项目'}`);
        if (!next.businessTypes.includes(row.name)) {
          if (next.businessTypes.length >= 20) throw conflict('USAGE_TYPES_FULL', '开单即占用的业态最多 20 个，请先到后台去掉不用的');
          next.businessTypes.push(row.name);
        }
        if (!next.leisureTypes!.includes(row.name)) next.leisureTypes!.push(row.name);
        next.pricing[row.name] = { feeItemId: row.itemId, minMinutes: row.minMinutes, stepMinutes: row.stepMinutes, openFeeItemId: null, extraPrice: row.extraPrice };
        result.types.push(row.name);
        // 价目表写了设备号的（店主 2026-12-11）按设备号建，不用前缀编号
        const wanted = row.codes.length ? row.codes : Array.from({ length: row.units }, (_, i) => leisureCode(t.prefix, i + 1));
        for (const [i, code] of wanted.entries()) {
          const n = i + 1;
          if (!SPACE_CODE_RE.test(code)) {
            result.skipped.push({ code, reason: '编码超过 8 位' });
            continue;
          }
          const [dup] = await tx<{ businessType: string }[]>`SELECT business_type FROM spaces WHERE code = ${code} AND store_id = ${currentStoreId()}`;
          if (dup) {
            if (dup.businessType !== row.name) result.skipped.push({ code, reason: `编码已是「${dup.businessType}」的` });
            continue;
          }
          await tx`
            INSERT INTO spaces (code, floor_id, business_type, capacity, display_name, sellable, verify_status, verified_by, verified_at, note, created_by)
            VALUES (${code}, ${input.floorId}, ${row.name}, 1, ${row.codes.length ? `${row.name} ${code}` : `${row.name} ${n} 号`}, true, 'confirmed', ${ctx.actor.id}, now(), '按价目表一键建（8.2.20）', ${ctx.actor.id})`;
          result.created.push(code);
        }
      }
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'leisure_setup',
        targetType: 'settings',
        detail: { floor: floor.code, types: result.types, created: result.created, skipped: result.skipped },
        ip: ctx.ip,
      });
      return next;
    },
    ctx,
  );
  return result;
}

/** 计费是不是已经跟价目表一样（一样的不再写规则）；手填了房费价格（hourPrice）的不算一样：价目表生效以后按收银项目的价（与一键建相同） */
const samePricing = (p: UsagePricing | undefined, r: LeisurePlanRow) =>
  !!p && p.feeItemId === r.itemId && p.minMinutes === r.minMinutes && p.stepMinutes === r.stepMinutes && p.extraPrice === r.extraPrice && (p.hourPrice ?? null) === null;

/** 出现最多的那个（一样多取先出现的）；没有为 null */
function mostCommon<T>(list: readonly T[]): T | null {
  const n = new Map<T, number>();
  for (const x of list) n.set(x, (n.get(x) ?? 0) + 1);
  let best: T | null = null;
  for (const [x, c] of n) if (best === null || c > n.get(best)!) best = x;
  return best;
}

/** 已有台位编码的前缀（去掉末尾的数字，取最多的那个；要是大写字母开头、最多 6 位） */
function prefixOf(codes: readonly string[]): string | null {
  const p = mostCommon(codes.map((c) => c.replace(/\d+$/, '')).filter((x) => /^[A-Z][0-9A-Z]{0,5}$/.test(x)));
  return p;
}

const MAX_TABLE_NO = 99;

/**
 * 价目表切换生效以后（店主 2026-12-11，docs/CRM_ROOM_FLOW.md 第 25 节）：按生效的价目表「娱乐价格」里按时长收费的几行，
 * 业态设成台位（休闲娱乐页「台位」列出）、计费跟着价目表（开台费照旧留着），台位不够价目表写的台数的补建；已有的台位不动、不停用。
 * 一种建不了（没对接收银项目、还在房型里、开单即占用的业态满了）只跳过那一种，写明原因。
 * 改的是开单即占用的规则：经办人没有「系统设置」权限的不做，回一句让店长到休闲娱乐点「按价目表一键建」。
 * 价目表「其他备注」写了设备号 / 房间号的（店主 2026-12-11 新模版）：台位就用这些编码建，已有的不动，被别的业态占了、停用着的写明原因。
 * 默认做法（待确认，PENDING_DECISIONS RF31）：建在这种业态已有台位的那一层，没有的建在别的台位最多的那一层，再没有的建在第一层；
 * 没写设备号的按台数编号：前缀沿用已有台位的，没有的用默认前缀（台球 TQ、乒乓球 PP……），序号从 01 起跳过已用的编码。
 */
export async function syncLeisureTables(deps: Deps, ctx: OpContext): Promise<LeisureSyncResult> {
  const out: LeisureSyncResult = { types: [], created: [], blocked: [], skippedAll: null };
  const plan = await leisurePlan(deps.sql);
  if (plan.rows.length === 0) return out;
  if (!can(ctx.actor, 'settings.manage')) {
    out.skippedAll = '台位没自动建：要「系统设置」权限（改的是开单即占用的规则）。请店长到休闲娱乐点「按价目表一键建」';
    return out;
  }
  // 都已经是台位、计费一样、台数够的什么都不写
  const before = await loadUsageRules(deps.sql);
  const allCodes = plan.rows.flatMap((r) => r.codes);
  const had = new Map(
    allCodes.length
      ? (
          await deps.sql<{ code: string; businessType: string; active: boolean }[]>`
          SELECT code, business_type, active FROM spaces WHERE store_id = ${currentStoreId()} AND code IN ${deps.sql(allCodes)}`
        ).map((x) => [x.code, x])
      : [],
  );
  // 设备号里有还没建的、被别的业态占了的、停用着的：都要进事务（建上，或写明原因）
  const short = (r: LeisurePlanRow) => (r.codes.length ? r.codes.some((c) => had.get(c)?.businessType !== r.name || !had.get(c)!.active) : r.existing < r.units);
  const todo = plan.rows.filter((r) => !r.problem && r.itemId !== null && (!(before.leisureTypes ?? []).includes(r.name) || !samePricing(before.pricing[r.name], r) || short(r)));
  if (todo.length === 0) {
    out.blocked = plan.rows.filter((r) => r.problem).map((r) => ({ name: r.name, reason: r.problem! }));
    return out;
  }
  await saveRuleSetting<UsageRules>(
    deps.sql,
    'usage_rules',
    loadUsageRules,
    async (cur, tx) => {
      out.types = [];
      out.created = [];
      out.blocked = [];
      await lockLedger(tx);
      const floors = await tx<{ id: number; code: string }[]>`
        SELECT id, code FROM floors WHERE active AND store_id = ${currentStoreId()} ORDER BY sort_order, code FOR SHARE`;
      const floorIds = new Set(floors.map((f) => Number(f.id)));
      const fresh = await leisurePlan(tx);
      const spaces = (
        await tx<{ code: string; businessType: string; floorId: number; active: boolean }[]>`
          SELECT code, business_type, floor_id, active FROM spaces WHERE store_id = ${currentStoreId()}`
      ).map((x) => ({ ...x, floorId: Number(x.floorId) }));
      const taken = new Set(spaces.map((x) => x.code));
      const next: UsageRules = { businessTypes: [...cur.businessTypes], pricing: { ...cur.pricing }, leisureTypes: [...(cur.leisureTypes ?? [])] };
      for (const row of fresh.rows) {
        if (row.problem || row.itemId === null) {
          out.blocked.push({ name: row.name, reason: row.problem ?? '没对接收银项目' });
          continue;
        }
        if (!next.leisureTypes!.includes(row.name)) {
          try {
            await assertNewTableTypes(tx, [row.name]);
          } catch (e) {
            if (!(e instanceof AppError)) throw e;
            out.blocked.push({ name: row.name, reason: e.message });
            continue;
          }
          if (!next.businessTypes.includes(row.name) && next.businessTypes.length >= 20) {
            out.blocked.push({ name: row.name, reason: '开单即占用的业态已经 20 个，先到后台去掉不用的' });
            continue;
          }
          if (!next.businessTypes.includes(row.name)) next.businessTypes.push(row.name);
          next.leisureTypes!.push(row.name);
        }
        const was = cur.pricing[row.name];
        next.pricing[row.name] = { feeItemId: row.itemId, minMinutes: row.minMinutes, stepMinutes: row.stepMinutes, openFeeItemId: was?.openFeeItemId ?? null, extraPrice: row.extraPrice };
        if (!(cur.leisureTypes ?? []).includes(row.name) || !samePricing(was, row)) out.types.push(row.name);
        const mine = spaces.filter((x) => x.businessType === row.name);
        // 价目表写了设备号的：要的就是这几个编码；已经有了的不动，被别的业态占了、停用了的写明原因
        const codesLeft = row.codes.filter((code) => {
          const had = spaces.find((x) => x.code === code);
          if (!had) return true;
          if (had.businessType !== row.name) out.blocked.push({ name: row.name, reason: `设备号 ${code} 在台账里已是「${had.businessType}」的，没建` });
          else if (!had.active) out.blocked.push({ name: row.name, reason: `台位 ${code} 停用着：要用在空间台账「房态房型」的「停用的空间」里改回在用` });
          return false;
        });
        let need = row.codes.length ? codesLeft.length : row.units - mine.filter((x) => x.active).length;
        if (need <= 0) continue;
        const tables = spaces.filter((x) => x.active && next.leisureTypes!.includes(x.businessType));
        const floorId = [mostCommon(mine.filter((x) => x.active).map((x) => x.floorId)), mostCommon(tables.map((x) => x.floorId)), floors[0] ? Number(floors[0].id) : null].find(
          (id): id is number => id !== null && floorIds.has(id),
        );
        if (floorId === undefined) {
          out.blocked.push({ name: row.name, reason: `台账里还没有在用的楼层，${need} 台没建` });
          continue;
        }
        const insert = async (code: string, display: string) => {
          await tx`
            INSERT INTO spaces (code, floor_id, business_type, capacity, display_name, sellable, verify_status, verified_by, verified_at, note, created_by)
            VALUES (${code}, ${floorId}, ${row.name}, 1, ${display}, true, 'confirmed', ${ctx.actor.id}, now(), '价目表切换生效时按「娱乐价格」自动建', ${ctx.actor.id})`;
          taken.add(code);
          spaces.push({ code, businessType: row.name, floorId, active: true });
          out.created.push(code);
        };
        if (row.codes.length) {
          for (const code of codesLeft) await insert(code, `${row.name} ${code}`);
          continue;
        }
        const prefix = prefixOf(mine.map((x) => x.code)) ?? row.prefix;
        for (let n = 1; need > 0 && n <= MAX_TABLE_NO; n++) {
          const code = leisureCode(prefix, n);
          if (!SPACE_CODE_RE.test(code)) break;
          if (taken.has(code)) continue;
          await insert(code, `${row.name} ${n} 号`);
          need--;
        }
        if (need > 0) out.blocked.push({ name: row.name, reason: `编码 ${leisureCode(prefix, 1)}…${leisureCode(prefix, MAX_TABLE_NO)} 都用了，还差 ${need} 台没建` });
      }
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'leisure_setup',
        targetType: 'settings',
        detail: { source: 'price_catalog_activate', catalog: fresh.catalogTitle, types: out.types, created: out.created, blocked: out.blocked },
        ip: ctx.ip,
      });
      return next;
    },
    ctx,
  );
  return out;
}

export function registerLeisureRoutes(app: FastifyInstance, deps: Deps) {
  app.get('/api/admin/leisure/plan', { preHandler: guard('settings.manage') }, async () => leisurePlan(deps.sql));
  app.post('/api/admin/leisure/setup', { preHandler: guard('settings.manage') }, async (req) => setupLeisure(deps, req.body, ctxOf(req)));
}
