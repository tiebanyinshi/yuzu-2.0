// 票种与来访的门票（店主 2026-10-27 #31；❓3 儿童免票、❓6 跳档宽限）。
//
// 票种在后台维护（12 小时档 / 24 小时档两个价）；接待时为每位客人选定票种并留存当时的票价，
// 在店期间可以改票种（留痕）；门票金额在结账时按在店时长计算（1206-06 / 07 / 08 起按实际定票种，见 @shared/ticket-pick 的 pickTicket）。
// 改成更便宜的票种或免票（接待时直接选免票也算）要值班经理及以上当场授权并填原因（R1.2，店主 2026-10-29 签认），
// 授权人与原因记在改票种记录上。
// 1205-00（店主 2026-12-05）：票种还记含的餐限哪几段、这张票吃哪一段收多少、时段票（夜间票）的起止；时段票只能在时段里入场、开票、改成它
// （接待、改票种、结账补选都经 assertTicketWindow）。1206-06 起入场、离场都在时段里才按时段票的一口价，过了时段按 12 / 24 小时档。
// 店主 2026-12-07：12 / 24 小时拆成两种票种——票种记时长 hours，保存时只给一个价（price）、一个含几餐（meals），照 ticketTiers 存进两档列；
// 不带 hours 的照旧按两档存（升级前的写法，hours 记空）。

import { z } from 'zod';
import { inTicketWindow, isFreeTicket, isTicketCut, ticketChangeNeedsGrant, ticketTiers, ticketWindowOf, ticketWindowText, type TicketHours, type TicketType } from '@shared/checkout';
import { MEAL_PERIOD_KEYS } from '@shared/dining-meals';
import { storeLinkedKey } from '@shared/price-store-linked';
import type { VisitDetail } from '@shared/frontdesk';
import type { Db, Sql, Tx } from '../../db';
import { consumeTicketGrant } from '../../auth/grants';
import { writeAudit } from '../../lib/audit';
import { clockIn } from '../../lib/dates';
import type { Deps, OpContext } from '../../lib/context';
import { badRequest, conflict, notFound, unprocessable } from '../../lib/errors';
import { cents, parse } from '../../lib/validate';
import { assertBillUnlocked, assertOpen, businessDate, loadFrontdeskRules, lockVisits, setTxTimeouts } from './common';
import { memberTicketExtensions } from '../ticket-extensions';
import { registerStoreLinkedCodes } from '../store-linked-codes';
import { DEFAULT_STORE_ID } from '../../lib/store-context';
import { loadTicketPick, pickViewOf, pickVisitTicket } from './ticket-pick';

export async function listTicketTypes(db: Db, all = false): Promise<TicketType[]> {
  // 带上门店的项目编码（店主 2026-12-11，PL2：价目表门店价格里那一项的编码，新建时取号，升级前的启动时补）
  return db<TicketType[]>`
    SELECT t.id, t.name, t.price_12h, t.price_24h, t.note, t.active, t.is_default, t.sort_order, t.meals_12h, t.meals_24h, t.meal_periods, t.meal_prices,
           t.window_start, t.window_end, t.auto_pick, t.hours, c.item_code
    FROM ticket_types t LEFT JOIN price_item_codes c ON c.store_id = ${DEFAULT_STORE_ID} AND c.entry_key = 'ticket:' || t.id
    WHERE ${all} OR t.active ORDER BY t.sort_order, t.id`;
}

/** 接待或改票种时取票种（必须启用）；不指定时取默认票种，没有默认票种时为 null */
export async function resolveTicketType(db: Db, id: number | undefined): Promise<TicketType | null> {
  const [row] =
    id === undefined
      ? await db<TicketType[]>`
          SELECT id, name, price_12h, price_24h, note, active, is_default, sort_order, meals_12h, meals_24h, meal_periods, meal_prices, window_start, window_end, auto_pick, hours
          FROM ticket_types WHERE is_default`
      : await db<TicketType[]>`
          SELECT id, name, price_12h, price_24h, note, active, is_default, sort_order, meals_12h, meals_24h, meal_periods, meal_prices, window_start, window_end, auto_pick, hours
          FROM ticket_types WHERE id = ${id}`;
  if (id !== undefined && (!row || !row.active)) throw unprocessable('TICKET_UNAVAILABLE', '所选票种不存在或已停用，请重新选择');
  return row ?? null;
}

/**
 * 时段票（1205-00 夜间票）只能在时段里选：开票（接待、补录接待）、改成它、结账补选它的这一刻要在时段里，客人入场的那一刻也要在时段里
 * （票价从入场算起，下午入场、晚上改成夜间票的不行）。不是时段票的什么都不查
 */
export function assertTicketWindow(type: Pick<TicketType, 'name' | 'windowStart' | 'windowEnd'>, moments: { at: Date; checkedInAt: Date | string }, timeZone: string) {
  const w = ticketWindowOf(type, timeZone);
  if (!w) return;
  const text = ticketWindowText(w);
  if (!inTicketWindow(w, moments.at)) {
    throw unprocessable('TICKET_WINDOW_CLOSED', `「${type.name}」只能在 ${text} 之间开票（现在 ${clockIn(timeZone, moments.at)}），请换别的票种`);
  }
  const entered = new Date(moments.checkedInAt);
  if (!inTicketWindow(w, entered)) {
    throw unprocessable('TICKET_WINDOW_CLOSED', `「${type.name}」只限 ${text} 之间入场的客人（这位客人 ${clockIn(timeZone, entered)} 入场），请换别的票种`);
  }
}

const mealCount = z.number('餐数必须是整数').int('餐数必须是整数').min(0, '餐数不能是负数').max(9, '最多 9 餐');

const TicketTypeInput = z
  .object({
    name: z.string().trim().min(1, '请填写票种名称').max(32, '名称最多 32 字'),
    // 店主 2026-12-07：时长 12 / 24 小时，带了就只看 price、meals（照 ticketTiers 存两档）；不带或为空的照旧给两档的价（升级前的写法）。
    // 2026-12-10（WQ1）加 6 小时：一定含畅玩券、一定参与按实际定票种、价大于 0
    hours: z
      .union([z.literal(6), z.literal(12), z.literal(24)], '时长只能是 6、12 或 24 小时')
      .nullable()
      .optional(),
    price: cents('票价').optional(),
    meals: mealCount.optional(),
    price12h: cents('12 小时档价格').optional(),
    price24h: cents('24 小时档价格').optional(),
    note: z.string().trim().max(100, '说明最多 100 字').default(''),
    active: z.boolean().default(true),
    isDefault: z.boolean().default(false),
    sortOrder: z.number().int().min(0).max(9999).default(0),
    // 8.2.8 含几餐：不带的修改时照旧、新建时为 0
    meals12h: mealCount.optional(),
    meals24h: mealCount.optional(),
    // 1205-00：含的餐限哪几段（空 = 哪一段都算）、这张票吃哪一段收多少（分）、时段票的起止（一天里的第几分钟）；不带的修改时照旧、新建时为空
    mealPeriods: z
      .array(z.enum(MEAL_PERIOD_KEYS, '餐段不正确'))
      .max(MEAL_PERIOD_KEYS.length)
      .refine((ks) => new Set(ks).size === ks.length, '餐段重复了')
      .optional(),
    mealPrices: z
      .partialRecord(
        z.enum(MEAL_PERIOD_KEYS, '餐段不正确'),
        z.number('餐费必须是整数（分）').int('餐费必须是整数（分）').min(1, '这张票吃这一餐的价要大于 0（不另定价的留空）').max(1_000_000, '餐费最多 ¥10,000'),
      )
      .optional(),
    windowStart: z.number('时间不正确').int('时间不正确').min(0, '时间不正确').max(1439, '时间不正确').nullable().optional(),
    windowEnd: z.number('时间不正确').int('时间不正确').min(0, '时间不正确').max(1439, '时间不正确').nullable().optional(),
    // 1206-07：参与结账时按实际定票种；不带的修改时照旧、新建时不参与
    autoPick: z.boolean('参与自动判定不正确').optional(),
  })
  .refine((v) => (v.hours ? v.price !== undefined : v.price12h !== undefined && v.price24h !== undefined), {
    message: '请填写票价',
    path: ['price'],
  })
  .refine((v) => !!v.hours || (v.price24h ?? 0) >= (v.price12h ?? 0), { message: '24 小时档价格不能低于 12 小时档', path: ['price24h'] })
  .refine((v) => !v.hours || (v.windowStart ?? null) === null, { message: '时段票（夜间票）不分 12 / 24 小时', path: ['hours'] })
  .refine((v) => v.hours !== 6 || (v.price ?? 0) > 0, { message: '6 小时票含畅玩券，票价要大于 0', path: ['price'] })
  .refine((v) => (v.windowStart === undefined) === (v.windowEnd === undefined) && (v.windowStart === null) === (v.windowEnd === null), {
    message: '时段票的开始和结束要一起填（不是时段票两个都空着）',
    path: ['windowEnd'],
  })
  .refine((v) => v.windowStart === null || v.windowStart === undefined || v.windowStart !== v.windowEnd, { message: '时段票的开始和结束不能是同一时间', path: ['windowEnd'] })
  .refine((v) => v.active || !v.isDefault, { message: '停用的票种不能设为默认', path: ['isDefault'] });
export type TicketTypeInputData = z.input<typeof TicketTypeInput>;

/** 新建或修改票种。改价只影响之后选定这一票种的客人；已在店的客人按接待时留存的票价计算 */
export async function saveTicketType(sql: Sql, id: number | null, raw: TicketTypeInputData, ctx: OpContext): Promise<TicketType[]> {
  const input = parse(TicketTypeInput, raw);
  await sql.begin(async (tx) => {
    // 票种保存之间串行：保证最多一个默认票种
    await tx`SELECT pg_advisory_xact_lock(hashtext('ticket_types'))`;
    const [dup] = await tx<{ id: number }[]>`SELECT id FROM ticket_types WHERE name = ${input.name} AND id IS DISTINCT FROM ${id}`;
    if (dup) throw conflict('DUPLICATE_NAME', `已有票种「${input.name}」`);
    if (input.isDefault) await tx`UPDATE ticket_types SET is_default = false, updated_at = now() WHERE is_default AND id IS DISTINCT FROM ${id}`;
    let before: TicketType | undefined;
    if (id) {
      [before] = await tx<TicketType[]>`
        SELECT id, name, price_12h, price_24h, note, active, is_default, sort_order, meals_12h, meals_24h, meal_periods, meal_prices, window_start, window_end, auto_pick, hours
        FROM ticket_types WHERE id = ${id} FOR UPDATE`;
      if (!before) throw notFound('票种不存在');
    }
    // 12 / 24 小时票：一个价、一个含几餐照 ticketTiers 存两档（含几餐没带的照这种票原来的）；两档的照旧
    const hours = input.hours ?? null;
    const tiers = hours
      ? ticketTiers(hours, input.price!, input.meals ?? (before ? (hours === 12 ? before.meals12h : before.meals24h) : 0))
      : { price12h: input.price12h!, price24h: input.price24h!, meals12h: input.meals12h ?? before?.meals12h ?? 0, meals24h: input.meals24h ?? before?.meals24h ?? 0 };
    // 没带的几样：修改时照旧、新建时为 0 / 空
    const meals = {
      meals12h: tiers.meals12h,
      meals24h: tiers.meals24h,
      mealPeriods: input.mealPeriods ?? before?.mealPeriods ?? [],
      mealPrices: input.mealPrices ?? before?.mealPrices ?? {},
      // 12 / 24 小时票不是时段票（改成 12 / 24 小时的，原来的时段去掉）
      windowStart: hours ? null : input.windowStart === undefined ? (before?.windowStart ?? null) : input.windowStart,
      windowEnd: hours ? null : input.windowEnd === undefined ? (before?.windowEnd ?? null) : input.windowEnd,
      // 6 小时票一定参与按实际定票种（WQ1：超过 6 小时要换 12 / 24 小时的票；库里有同样的 CHECK）
      autoPick: hours === 6 ? true : (input.autoPick ?? before?.autoPick ?? false),
    };
    if (id) {
      await tx`
        UPDATE ticket_types SET name = ${input.name}, hours = ${hours}, price_12h = ${tiers.price12h}, price_24h = ${tiers.price24h}, note = ${input.note},
                                active = ${input.active}, is_default = ${input.isDefault}, sort_order = ${input.sortOrder},
                                meals_12h = ${meals.meals12h}, meals_24h = ${meals.meals24h}, meal_periods = ${meals.mealPeriods}::text[],
                                meal_prices = ${tx.json(meals.mealPrices as never)}, window_start = ${meals.windowStart}, window_end = ${meals.windowEnd},
                                auto_pick = ${meals.autoPick}, updated_at = now()
        WHERE id = ${id}`;
    } else {
      const [made] = await tx<{ id: number }[]>`
        INSERT INTO ticket_types (name, hours, price_12h, price_24h, note, active, is_default, sort_order, meals_12h, meals_24h, meal_periods, meal_prices, window_start, window_end, auto_pick)
        VALUES (${input.name}, ${hours}, ${tiers.price12h}, ${tiers.price24h}, ${input.note}, ${input.active}, ${input.isDefault}, ${input.sortOrder},
                ${meals.meals12h}, ${meals.meals24h}, ${meals.mealPeriods}::text[], ${tx.json(meals.mealPrices as never)}, ${meals.windowStart}, ${meals.windowEnd}, ${meals.autoPick})
        RETURNING id`;
      // 新票种在同一个事务里取门店的项目编码（PL2；锁门店计数一行，在票种的锁之后）
      await registerStoreLinkedCodes(tx, [storeLinkedKey.ticket(Number(made!.id))], { staffId: ctx.actor.id, source: 'add' });
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'ticket_type_saved',
      targetType: 'ticket_type',
      targetId: id ?? undefined,
      detail: { name: input.name, before: before ?? null, after: { ...input, hours, price12h: tiers.price12h, price24h: tiers.price24h, ...meals } },
      ip: ctx.ip,
    });
  });
  return listTicketTypes(sql, true);
}

export const VisitTicketInput = z.object({
  ticketTypeId: z.number('请选择票种').int().positive('请选择票种'),
  /** 改成更便宜的票种或免票时，值班经理及以上当场签发的授权编号（原因随授权填写） */
  grantId: z.uuid('授权编号格式不正确').nullable().default(null),
});

/** 降档 / 免票的授权人与原因（记在改票种记录上） */
export interface TicketApproval {
  approverId: number;
  approverName: string;
  reason: string;
}

/** 需要授权却没有带授权时的提示（接待、改票种共用） */
export function ticketAuthRequired(items: { tagCode: string; ticketTypeId: number; name: string; free: boolean }[]) {
  const first = items[0]!;
  return unprocessable(
    'TICKET_AUTH_REQUIRED',
    `手牌 ${items.map((i) => i.tagCode).join('、')} 选「${first.name}」${first.free ? '是免票' : '比原来的票种便宜'}，需要值班经理、店总或店主当场授权并填写原因`,
    { items: items.map(({ tagCode, ticketTypeId }) => ({ tagCode, ticketTypeId })) },
  );
}

/** 改票种（在店期间）：留存新票种当前的票价，记一条改票种记录；改成更便宜的票种或免票要当场授权（8.3.50 起开关关着，不用授权、照旧进日结异常） */
export async function setVisitTicket(deps: Deps, visitId: number, raw: unknown, ctx: OpContext) {
  const input = parse(VisitTicketInput, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
    assertOpen(visit);
    assertBillUnlocked(visit);
    const [cur] = await tx<{ ticketTypeId: number | null; price12h: number | null; price24h: number | null; hours: TicketHours | null; tagCode: string; checkedInAt: string }[]>`
      SELECT v.ticket_type_id, v.ticket_price_12h AS price12h, v.ticket_price_24h AS price24h, tt.hours, t.code AS tag_code, v.checked_in_at
      FROM visits v JOIN hand_tags t ON t.id = v.tag_id LEFT JOIN ticket_types tt ON tt.id = v.ticket_type_id WHERE v.id = ${visitId}`;
    if (cur!.ticketTypeId === input.ticketTypeId) throw badRequest('票种没有变化');
    const type = (await resolveTicketType(tx, input.ticketTypeId))!;
    // 1205-00：时段票（夜间票）只能在时段里改成它，而且客人是在时段里入场的
    assertTicketWindow(type, { at, checkedInAt: cur!.checkedInAt }, deps.config.timezone);
    // 现在的票：留存的票价 + 票种的时长（12 小时票的 24 小时档不拿来比，见 isTicketCut）
    const current = cur!.ticketTypeId === null ? null : { price12h: cur!.price12h!, price24h: cur!.price24h!, hours: cur!.hours === null ? null : (Number(cur!.hours) as TicketHours) };
    let approval: TicketApproval | null = null;
    if (ticketChangeNeedsGrant(type, current)) {
      if (!input.grantId) throw ticketAuthRequired([{ tagCode: cur!.tagCode, ticketTypeId: type.id, name: type.name, free: isFreeTicket(type) }]);
      // 授权最后加锁并核销（业务回滚时一起回滚）
      approval = await consumeTicketGrant(tx, {
        grantId: input.grantId,
        actor: ctx.actor,
        needed: [{ tagCode: cur!.tagCode, ticketTypeId: type.id }],
        usedRef: `ticket:${visitId}:${type.id}`,
      });
    }
    await applyVisitTicket(tx, visitId, cur!.ticketTypeId, type, ctx.actor.id, at, approval);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_ticket',
      targetType: 'visit',
      targetId: visitId,
      detail: {
        visitNo: visit.visitNo,
        from: cur!.ticketTypeId,
        to: type.id,
        name: type.name,
        ...(approval ? { approval: { approverId: approval.approverId, approverName: approval.approverName, reason: approval.reason, grantId: input.grantId } } : {}),
        // 8.3.50：不用授权时往便宜改（免票或更便宜的票种）照样记下，进日结异常与每日敏感操作汇总
        ...(!approval && isTicketCut(type, current) ? { cut: true } : {}),
      },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
}

/** 写入来访的票种与票价快照，并记一条改票种记录（调用方已锁来访）；降档 / 免票时记下授权人与原因 */
export async function applyVisitTicket(tx: Tx, visitId: number, fromTypeId: number | null, type: TicketType, operatorId: number, at: Date, approval: TicketApproval | null = null) {
  await tx`
    UPDATE visits SET ticket_type_id = ${type.id}, ticket_price_12h = ${type.price12h}, ticket_price_24h = ${type.price24h}
    WHERE id = ${visitId}`;
  await tx`
    INSERT INTO visit_ticket_changes (visit_id, from_type_id, to_type_id, price_12h, price_24h, operator_id, created_at, approved_by, reason)
    VALUES (${visitId}, ${fromTypeId}, ${type.id}, ${type.price12h}, ${type.price24h}, ${operatorId}, ${at},
            ${approval?.approverId ?? null}, ${approval?.reason ?? null})`;
}

/**
 * 来访详情里的门票：按留存的票价与当前时刻计算（1206-06 / 07 / 08 起按实际定票种：typeId、name、两档票价照旧是入场选的那一种，
 * amount、tierLabel 是定出来的，pick 写定成了哪几张、为什么、随票餐费）。
 * 会员的浴票延迟（v0.7.25 续）：在店的按门店当前营业日 today 推算会员的档阶，与结账核对、看板同一算法
 * （测试会话预检 46009c2：原来用接待那一天，跨营业日时体验已到期、到期处理还没跑的会员，详情与核对的门票不一致）；
 * 已结账离店的按结账单记下的（快照），不再按现在的档阶重算
 */
export async function visitTicket(db: Db, visitId: number, at: Date, today: string, timeZone: string): Promise<VisitDetail['ticket']> {
  const [v] = await db<
    {
      typeId: number | null;
      name: string | null;
      price12h: number | null;
      price24h: number | null;
      checkedInAt: string;
      ticketEndAt: string | null;
      memberId: number | null;
      status: string;
      segmentsDelta: number;
      windowStart: number | null;
      windowEnd: number | null;
      hours: number | null;
    }[]
  >`
    SELECT v.ticket_type_id AS type_id, t.name, v.ticket_price_12h AS price12h, v.ticket_price_24h AS price24h, v.checked_in_at, v.ticket_end_at,
           v.member_id, v.status, v.ticket_segments_delta AS segments_delta, t.window_start, t.window_end, t.hours
    FROM visits v LEFT JOIN ticket_types t ON t.id = v.ticket_type_id WHERE v.id = ${visitId}`;
  if (!v || v.typeId === null) return null;
  const rules = await loadFrontdeskRules(db);
  const prices = { price12h: v.price12h!, price24h: v.price24h! };
  const extension = v.status === 'open' ? await currentExtension(db, v.memberId, today) : await checkoutExtension(db, visitId);
  // 反结账后重结：门票计到第一次结账的时刻
  const end = v.ticketEndAt ? new Date(v.ticketEndAt) : at;
  const grace = rules.overtimeGraceMinutes + (extension?.minutes ?? 0);
  const ctx = await loadTicketPick(db, [visitId], timeZone);
  const row = { id: visitId, ticketTypeId: v.typeId, ticketName: v.name, price12h: v.price12h, price24h: v.price24h, checkedInAt: v.checkedInAt, ticketSegmentsDelta: v.segmentsDelta };
  const p = pickVisitTicket(ctx, row, end, grace)!;
  return {
    typeId: v.typeId,
    name: v.name!,
    ...prices,
    hours: v.hours === null ? null : (Number(v.hours) as TicketHours),
    segments: p.segments,
    tierLabel: p.tierLabel,
    amount: p.ticketAmount,
    nextJumpAt: p.nextJumpAt,
    nextAmount: p.nextTicketAmount,
    endAt: v.ticketEndAt ? new Date(v.ticketEndAt).toISOString() : null,
    extension,
    segmentsDelta: p.segmentsDelta,
    rawSegments: p.rawSegments,
    pick: pickViewOf(ctx, row, p, end, grace),
  };
}

type VisitExtension = NonNullable<VisitDetail['ticket']>['extension'];

/** 在店客人：会员此刻（门店当前营业日）的浴票延迟 */
async function currentExtension(db: Db, memberId: number | null, today: string): Promise<VisitExtension> {
  if (!memberId) return null;
  const e = (await memberTicketExtensions(db, [Number(memberId)], today)).get(Number(memberId));
  return e ? { minutes: e.minutes, benefitId: e.benefitId, code: e.code, name: e.name } : null;
}

/** 已结账的客人：最近一张有效结账单记下的浴票延迟 */
async function checkoutExtension(db: Db, visitId: number): Promise<VisitExtension> {
  const [r] = await db<{ minutes: number; benefitId: number | null; code: string | null; name: string | null }[]>`
    SELECT cb.ticket_extension_minutes AS minutes, cb.ticket_extension_benefit_id AS benefit_id, be.code, be.name
    FROM checkout_bills cb JOIN checkouts c ON c.id = cb.checkout_id LEFT JOIN benefits be ON be.id = cb.ticket_extension_benefit_id
    WHERE cb.visit_id = ${visitId} AND c.status = 'completed' ORDER BY c.id DESC LIMIT 1`;
  if (!r || r.minutes <= 0 || r.benefitId === null) return null;
  return { minutes: r.minutes, benefitId: Number(r.benefitId), code: r.code ?? '', name: r.name ?? '' };
}
