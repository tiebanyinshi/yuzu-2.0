/**
 * 前端线第三波：餐厅入口新版（MealGateDeskPage）用的纯函数——此刻是哪一餐、下一餐几点、这一位这一餐怎么收、
 * 刷到的牌为什么不能加进这一组、登上以后还剩几餐、这一餐的统计与今天共几条、作废时找账单上的那一行餐费、读卡器在这一页怎么读。
 * 收费规则照柚子（@shared/dining-meals 与服务端 dining-meals.ts），这里只拼给人看的话，不另算一套价。
 */
import { awayUntilText } from '@shared/away-lock';
import { TAG_CODE_PATTERN, normalizeTagCode, type BillLine } from '@shared/frontdesk';
import { CARD_UID_PATTERN, normalizeCardUid, type TagCardFound } from '@shared/frontdesk-risk';
import { MEAL_PERIOD_LABELS, mealPeriodAt, mealPeriodRange, type MealEntryPreview, type MealEntryRow, type MealPeriod, type MealPeriodKey } from '@shared/dining-meals';
import { formatYuan } from '@shared/money';

/** 「刚刚」角标留多久（同休闲娱乐：2 分钟） */
export const JUST_MS = 2 * 60_000;

/** 此刻的餐段（照服务端：价钱 0 的段不供餐） */
export const periodAt = (periods: readonly MealPeriod[], minute: number) => mealPeriodAt(periods, minute);

/** 不在供餐时间：下一餐是哪一餐、几点开始（按一天里的分钟往后找，过了夜宵就是明天的早餐） */
export function nextPeriod(periods: readonly MealPeriod[], minute: number): MealPeriod | null {
  const open = periods.filter((p) => p.price > 0);
  if (!open.length) return null;
  const ahead = (p: MealPeriod) => (p.start - minute + 1440) % 1440;
  return [...open].sort((a, b) => ahead(a) - ahead(b))[0]!;
}

/** 这一段的收费写成一句（餐段那一行）。1206-07 起入口不拦人：含餐的、随门票结的折 0（随门票结的结账时按吃了哪几餐定票种），别的照价 */
export const periodPriceText = (p: Pick<MealPeriod, 'price'>) => `含餐的、随门票结的折 0；别的 ${formatYuan(p.price)} / 位（票种单定了价的照票种的价）`;

/** 不在供餐时间那一句：「现在不是供餐时间，下一餐 早餐 06:00 开始」 */
export function closedText(periods: readonly MealPeriod[], minute: number): string {
  const n = nextPeriod(periods, minute);
  if (!n) return '现在不是供餐时间：后台「餐饮设置」里没有设供餐的餐段';
  return `现在不是供餐时间，下一餐 ${MEAL_PERIOD_LABELS[n.key]} ${mealPeriodRange(n).split('–')[0]} 开始`;
}

/** 票里不含餐：说清是哪个票种、要含餐去后台「项目与价格 → 门票票种」设含几餐 */
export const noMealText = (ticketName: string | null) => (ticketName ? `票种「${ticketName}」没设含餐：后台「门票票种」里设 12 / 24 小时档含几餐` : '票里不含餐');

type ChargeOf = Pick<MealEntryPreview, 'allowance' | 'ticketName' | 'covers' | 'cap' | 'capUsed'> & { period: NonNullable<MealEntryPreview['period']> };

/** 含餐的为什么含（含餐自助 2026-12-10，ZS1、ZS2）：早餐、午餐、夜宵「票含午餐，吃几顿都含」；晚餐「这次能含 1 顿晚餐，这是第 1 顿」 */
export const includedReason = (p: ChargeOf) => (p.cap === null ? `票含${p.period.label}，吃几顿都含` : `这次能含 ${p.cap} 顿${p.period.label}，这是第 ${p.capUsed + 1} 顿`);

/**
 * 照价的为什么照价：票种没设含餐的写明是哪个票种、去哪设（2026-12-04 收银需求 11：「全日自助餐」升级时没填含几餐，被当成不含餐）；
 * 票不含这一餐；含的晚餐已经吃过了（每张票一顿）
 */
export const paidReason = (p: ChargeOf) => (p.allowance <= 0 ? noMealText(p.ticketName) : !p.covers ? `票不含${p.period.label}` : `含的 ${p.cap ?? 0} 顿${p.period.label}已用完`);

/** 这一位这一餐怎么收（预览给的）：随门票结（1206-07）、含餐折 0（为什么含），或照价多少（为什么照价） */
export function chargeText(p: MealEntryPreview): string {
  if (!p.period) return '现在不是供餐时间';
  if (p.kind === 'ticket') return '随门票结：先折 0，结账时按吃了哪几餐定票种';
  const c = { ...p, period: p.period };
  if (p.kind === 'included') return `含餐（${includedReason(c)}），折 0`;
  return `照价 ${formatYuan(p.period.price)}（${paidReason(c)}）`;
}

/**
 * 登记以后这一餐还能含几顿（登记接口回的是登记以后的预览：capUsed 已经算上刚登的这一顿；不到 0）。
 * 含餐自助（2026-12-10）：只有晚餐有数，早餐、午餐、夜宵吃几顿都含，为 null
 */
export const mealsLeft = (after: Pick<MealEntryPreview, 'cap' | 'capUsed'>) => (after.cap === null ? null : Math.max(0, after.cap - after.capUsed));

/**
 * 登上的这一位在「刚刚」里那一句：含餐的「A8061 含餐折 0」（晚餐「A8061 含餐折 0（晚餐还剩 0 顿）」）、照价的「A8061 照价 ¥299.00」、
 * 随门票结的「A8061 随门票结」。含餐 / 照价看登记前的预览（服务端按它核对 expected.kind）；还剩几顿看登记接口回的（没拿到、不限顿数的不写）
 */
export function mealDoneText(code: string, before: MealEntryPreview, after: MealEntryPreview | null): string {
  if (before.kind === 'ticket') return `${code} 随门票结`;
  if (before.kind === 'included') {
    const left = after ? mealsLeft(after) : null;
    return `${code} 含餐折 0${left !== null ? `（${before.period?.label ?? ''}还剩 ${left} 顿）` : ''}`;
  }
  return `${code} 照价 ${formatYuan(before.period?.price ?? 0)}`;
}

/** 这一组里的一位 */
export interface Member {
  code: string;
  preview: MealEntryPreview;
}

/** 这一组照价的合计（分）；含餐、随门票结的折 0 不算 */
export const groupPaid = (group: readonly Member[]) => group.reduce((s, m) => s + (m.preview.kind === 'paid' && m.preview.period ? m.preview.period.price : 0), 0);

/** 已经登记过的那一条（同一次来访、同一餐、没作废的） */
export const enteredRow = (entries: readonly MealEntryRow[], visitId: number, period: MealPeriodKey) => entries.find((e) => e.visitId === visitId && e.period === period && !e.voided) ?? null;

/**
 * 预览看完、加进这一组之前：这张牌为什么不能登记（能登记返回 null）。
 * 不在供餐时间、这一餐已经登记过（写几点、谁登的）、锁牌外出（8.3.47 起预览带着，平板也看得到）；1206-07 起票不含这一餐的也不拦
 */
export function previewProblem(p: MealEntryPreview, entries: readonly MealEntryRow[], hm: (iso: string) => string): string | null {
  if (!p.period) return `手牌 ${p.tagCode}：现在不是供餐时间，不能登记`;
  if (p.entered) {
    const row = enteredRow(entries, p.visitId, p.period.key);
    return `手牌 ${p.tagCode} 今天的${p.period.label}已经登记过了${row ? `（${hm(row.at)} · ${row.staffName}）` : ''}，不再登记`;
  }
  if (p.awayLock) return `手牌 ${p.tagCode} 的客人锁牌外出（${awayUntilText(p.awayLock.lockUntil, hm)}），不能登记；客人回来先在收银台解锁`;
  return null;
}

/** 这一餐的统计：登记几位、折 0 几位（含餐与随门票结）、照价几位多少钱（作废的不算）；不在供餐时间（period 为 null）算今天全部的（同 demo「今天登记」） */
export function periodStats(entries: readonly MealEntryRow[], period: MealPeriodKey | null) {
  const list = entries.filter((e) => !e.voided && (!period || e.period === period));
  const paid = list.filter((e) => e.kind === 'paid');
  return { count: list.length, included: list.length - paid.length, paid: paid.length, paidSum: paid.reduce((s, e) => s + e.price, 0) };
}

/** 今天一共登记了几条（同旧版「今天登记的（N）」：作废的也算，另写作废了几条） */
export const todayTotal = (entries: readonly MealEntryRow[]) => ({ all: entries.length, voided: entries.filter((e) => e.voided).length });

/** 今天登记的列表：没作废的在前（最新的在前），作废的划线排在后面 */
export const sortEntries = (entries: readonly MealEntryRow[]) => [...entries].sort((a, b) => Number(a.voided) - Number(b.voided) || b.id - a.id);

/** 作废登记：入口列表带着那一行餐费的明细编号（8.3.47 入1），在这位客人的账单里按编号找那一行（找不到返回 null，不再按名字、金额去对） */
export const mealLineOf = (lines: readonly BillLine[], e: Pick<MealEntryRow, 'lineId'>): BillLine | null => lines.find((l) => l.id === e.lineId) ?? null;

/** 选中作废的一行时写「原因 · 作废人 时间」（照 demo）；账单那一行没带作废人、时间的就少写那一段 */
export function voidedText(line: Pick<BillLine, 'voidReason' | 'voidedByName' | 'voidedAt'>, hm: (iso: string) => string): string {
  const who = [line.voidedByName, line.voidedAt ? hm(line.voidedAt) : null].filter(Boolean).join(' ');
  return [line.voidReason?.trim() || '原因没写', who].filter(Boolean).join(' · ');
}

/** 输进来的像不像牌号（A8061、8061） */
export function toTagCode(raw: string): string | null {
  const code = normalizeTagCode(raw);
  return TAG_CODE_PATTERN.test(code) ? code : null;
}

/** 作废原因像不像读卡器打进来的（牌号或芯片号：只有字母数字、没有别的字）——同休闲娱乐的撤单原因 */
export function looksLikeScan(raw: string): boolean {
  const t = raw.trim();
  return TAG_CODE_PATTERN.test(normalizeTagCode(t)) || (/^[0-9A-Za-z:\-\s]+$/.test(t) && /\d/.test(t) && CARD_UID_PATTERN.test(normalizeCardUid(t)));
}

/** 按芯片号查到的牌能不能登记进餐：要有在店的客人（锁牌外出、这一餐登记过没有，看预览） */
export function mealCardProblem(f: TagCardFound): string | null {
  const code = f.tag.code;
  if (f.state === 'in_use') return null;
  if (f.state === 'inactive') return `手牌 ${code} 已停用，不能登记进餐`;
  return `手牌 ${code} ${f.state === 'locked' ? `已锁定（${f.tag.lockReason ?? '原因未填'}），` : ''}现在没有在店的客人，不能登记进餐`;
}

/**
 * 读卡器在这一页怎么读：没在问的时候滴卡 = 敲了这个牌号（加进这一组）；
 * 就地问一句（作废原因）、正在登记整组、有一笔结果待确认没处理时不读，只提示一句（读卡器打的字恢复成滴卡前的）
 */
export function mealSwipePaused(s: { askTitle: string | null; registering: boolean; voiding: boolean }): string | null {
  if (s.registering) return '正在登记这一组：刷卡没有读，等登记完再刷';
  if (s.voiding) return '正在作废登记：刷卡没有读，等这一步做完再刷';
  if (s.askTitle) return `正在「${s.askTitle}」这一步：刷卡没有读，卡号也没有打进框里；先回车或 Esc 结束这一步再刷`;
  return null;
}

/** 服务端拒绝登记的原因写成给门口看的一句（服务端的话本来就是给人看的；没带牌号的前面加上牌号） */
export const rejectText = (message: string, tag: string) => (message.includes(tag) ? message : `手牌 ${tag}：${message}`);
