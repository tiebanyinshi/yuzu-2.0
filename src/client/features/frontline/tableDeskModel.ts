/**
 * 前端线第三波：桌台新版（TableDeskPage）用的纯逻辑——桌的状态、分区与结账方式、菜的出品状态、找桌、预计恢复时间、退菜分级。
 * 不依赖 React，tests/frontline-tables.test.ts 直接测。
 */
import { TABLE_ZONES, type DiningRules, type PendingDish, type TableSessionDetail, type TablesBoard } from '@shared/dining';
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import { calendarDateOf, zonedTime } from '@shared/business-date';
import { toHalfWidth } from '@shared/halfwidth';
import { shiftDate } from '@shared/labels';
import { MP_CODE } from '@shared/mp';
import { mainTagOf } from '@shared/table-main-tag';
import { tagBlocked } from './deskTagText';

export type Tile = TablesBoard['tables'][number];
export type Line = TableSessionDetail['lines'][number];

/** 桌的六种状态（照 demo）：空闲、待点菜、用餐中、待催、待清台（已去结账要主线补，先归在这里）、维修中 */
export type TileState = 'free' | 'open' | 'eat' | 'late' | 'dirty' | 'fix';
export const TILE_STATES: readonly TileState[] = ['free', 'open', 'eat', 'late', 'dirty', 'fix'];
/** 看板顶部状态筛选：全部、全部在用（待点菜 / 用餐中 / 待催），或单个具体状态 */
export type TileFilter = 'all' | 'busy' | TileState;
export function matchesTileFilter(state: TileState, filter: TileFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'busy') return state === 'open' || state === 'eat' || state === 'late';
  return state === filter;
}

/** 颜色只用柚子的主题色（room-* 四色只给房态用，tests/room-colors.test.ts）；颜色加文字 */
export const TILE_META: Record<TileState, { label: string; card: string; text: string; dot: string; chip: string }> = {
  free: { label: '空闲', card: 'border-dashed border-line-strong bg-card', text: 'text-pine', dot: 'bg-pine', chip: 'bg-pine-tint text-pine' },
  open: { label: '待点菜', card: 'border-lake/50 bg-lake-soft', text: 'text-lake', dot: 'bg-lake', chip: 'bg-lake-soft text-lake' },
  eat: { label: '用餐中', card: 'border-yuzu-deep/40 bg-yuzu-tint', text: 'text-yuzu-deep', dot: 'bg-yuzu-deep', chip: 'bg-yuzu-soft text-yuzu-deep' },
  late: { label: '待催', card: 'border-clay/60 bg-clay-soft', text: 'text-clay', dot: 'bg-clay', chip: 'bg-clay-soft text-clay' },
  dirty: { label: '待清台', card: 'border-ember/60 bg-ember-soft', text: 'text-ember-deep', dot: 'bg-ember', chip: 'bg-ember-soft text-ember-deep' },
  fix: { label: '维修中', card: 'border-line-strong bg-paper-3', text: 'text-ink-2', dot: 'bg-ink-4', chip: 'bg-paper-3 text-ink-2' },
};

/** 「12 分钟」「1 小时 05 分」（待清台多久；8.3.25 从删掉的旧版 TableReminders.tsx 搬来） */
export const minutesLabel = (m: number) => (m < 60 ? `${m} 分钟` : `${Math.floor(m / 60)} 小时${m % 60 ? ` ${String(m % 60).padStart(2, '0')} 分` : ''}`);

/** 一桌最早一道没出餐的菜等了几分钟（等叫的不算，服务端给的 oldestWaitingAt）；没有为 null */
export const waitedMinutes = (t: Tile, now: number): number | null => (t.session?.oldestWaitingAt ? Math.max(0, Math.floor((now - new Date(t.session.oldestWaitingAt).getTime()) / 60_000)) : null);

/** 需求方第 5 条选 A：照柚子一个数（餐饮规则「多少分钟没出餐标红」，默认 15），餐厅、水吧共用 */
export function tileState(t: Tile, now: number, warnMinutes: number): TileState {
  const s = t.session;
  if (s) {
    const w = waitedMinutes(t, now);
    if (w !== null && w >= warnMinutes) return 'late';
    return s.lineCount === 0 ? 'open' : 'eat';
  }
  if (t.state === 'dirty') return 'dirty';
  if (t.state === 'maintenance') return 'fix';
  return 'free';
}

// ───────────── 分区与结账方式（需求方第 1 条选 A） ─────────────

/**
 * 按区域定结账方式（需求方 2026-12-01 第 1 条 A）：散桌、包厢挂手牌（开台感应主牌，收银台一起结）；吧台座不用手牌、在桌台结。
 * 区域配置要主线补，先按柚子的四个分区名定：散桌、景观包厢算「挂手牌」，其余（休闲水吧区、休息果吧区、别的区域）算「桌台结账」。
 * 挂手牌的那一套（开台记主牌、菜挂手牌、收银台一起结）也要主线补：现在主牌写进称呼，账照旧记在桌上、在这一页结；
 * 没有手牌的客人（只来吃饭的）空着回车照样开台；收银台结那张主牌时会提醒桌上还有多少没结（2026-12-31 试营业前排查）
 */
export const TAG_ZONES: readonly string[] = ['散桌', '景观包厢'];
export type PayMode = 'tag' | 'bill';
export const payModeOf = (area: string): PayMode => (TAG_ZONES.includes(area) ? 'tag' : 'bill');
export const PAY_MODE_TEXT: Record<PayMode, string> = {
  tag: '开台感应主牌（没有手牌的直接回车），在桌台结账；收银台一起结暂未开放',
  bill: '不用手牌、在桌台结账',
};

export interface Zone {
  key: string;
  label: string;
  tables: Tile[];
}
/**
 * 分区：按「餐饮设置 → 分区」的顺序（有桌的）在前，别的区域按出现的先后跟在后面（没写区域的叫「未分区」）。
 * order 是桌台页接口带的分区顺序（菜单配置第 2 批）；没带时照柚子默认的四个分区排
 */
export function zonesOf(tables: readonly Tile[], order: readonly string[] = TABLE_ZONES): Zone[] {
  const list: Zone[] = order.map((z) => ({ key: z, label: z, tables: tables.filter((t) => t.area === z) })).filter((z) => z.tables.length > 0);
  const others = new Map<string, Tile[]>();
  for (const t of tables) if (!order.includes(t.area)) others.set(t.area, [...(others.get(t.area) ?? []), t]);
  for (const [area, list2] of others) list.push({ key: area || '-', label: area || '未分区', tables: list2 });
  return list;
}

export interface ZoneStats {
  busy: number;
  guests: number;
  pending: number;
  amount: number;
  /** 8.3.25（照旧版分区卡片）：没在用餐的桌里空闲、待清台、维修中各几桌 */
  free: number;
  dirty: number;
  fix: number;
}
export const zoneStats = (list: readonly Tile[]): ZoneStats => {
  const busy = list.filter((t) => t.session);
  const idle = (state: string) => list.filter((t) => !t.session && t.state === state).length;
  return {
    busy: busy.length,
    guests: busy.reduce((n, t) => n + t.session!.guests, 0),
    pending: busy.reduce((n, t) => n + t.session!.pendingDishes, 0),
    amount: busy.reduce((n, t) => n + t.session!.amount, 0),
    free: idle('available'),
    dirty: idle('dirty'),
    fix: idle('maintenance'),
  };
};

// ───────────── 主牌（写在称呼里）、找桌 ─────────────

/** 主牌的写法在 @shared/table-main-tag（收银台结手牌前按它提醒桌上还有多少没结） */
export { mainTagLabel, mainTagOf } from '@shared/table-main-tag';

/** 没有收款权限的岗位按「结账」时写的：钱由谁收、客人去哪报什么（餐厅服务员没有收款权限，收银员没有桌台页的入口，两边接不上） */
export const noCheckoutHint = (table: string) => `请客人到收银台报桌号 ${table}：收银员在收银台敲 ${table} 回车就到这张桌，再按 F8 收款`;

/** 输入框里敲的：先规范成半角、去空格、大写 */
export const normalizeInput = (raw: string) => toHalfWidth(raw).trim().replace(/\s+/g, '').toUpperCase();

/** 敲的是不是桌号：按桌名对（不分大小写） */
export const matchTable = (raw: string, tables: readonly Tile[]): Tile | null => {
  const q = normalizeInput(raw);
  if (!q) return null;
  return tables.find((t) => t.name.toUpperCase().replace(/\s+/g, '') === q) ?? null;
};

/** 像不像牌号（敲手牌找桌、开台问主牌时用） */
export const asTagCode = (raw: string): string | null => {
  const c = normalizeTagCode(normalizeInput(raw));
  return TAG_CODE_PATTERN.test(c) ? c : null;
};

/** 这张手牌在哪桌当主牌（主牌写在称呼里；服务端记主牌要主线补） */
export const tableOfTag = (tables: readonly Tile[], code: string): Tile | null =>
  tables.find((t) => mainTagOf(t.session?.guestLabel) === code || (t.shared ?? []).some((x) => mainTagOf(x.guestLabel) === code)) ?? null;

/** 前台看板上用得到的那几样：牌号和来访的同行组 */
export type GroupBoard = { tags: readonly { code: string; visit: { groupId: number | null } | null }[] };

/** 同组的牌：按前台看板的同行组（visit.groupId）找同组当主牌的那桌；不是同组、同组没人当主牌的为 null */
export function tableOfGroupTag(tables: readonly Tile[], board: GroupBoard, code: string): { table: Tile; main: string } | null {
  const g = board.tags.find((t) => t.code === code)?.visit?.groupId;
  if (!g) return null;
  for (const x of board.tags) {
    if (x.code === code || x.visit?.groupId !== g) continue;
    const table = tableOfTag(tables, x.code);
    if (table) return { table, main: x.code };
  }
  return null;
}

/** 称呼一栏显示什么：会员名、主牌、称呼，都没有写「散客」 */
export const guestOf = (s: { memberName: string | null; guestLabel: string }) => s.memberName ?? (s.guestLabel || '散客');

// ───────────── 菜的出品状态 ─────────────

export type LineTone = 'hold' | 'wait' | 'late' | 'done' | 'up' | 'void' | 'none';
export const LINE_TONE_CHIP: Record<LineTone, string> = {
  hold: 'bg-lake-soft text-lake',
  wait: 'bg-paper-2 text-ink-2',
  late: 'bg-clay-soft text-clay',
  done: 'bg-pine-soft text-pine',
  up: 'text-ink-3',
  void: 'bg-clay-soft text-clay',
  none: 'text-ink-3',
};
export const isGiftLine = (l: Line) => l.status === 'voided' && (l.voidReason ?? '').startsWith('赠送');
const minsSince = (at: string, now: number) => Math.max(0, Math.floor((now - new Date(at).getTime()) / 60_000));

/** 一张还没上齐的出品单到哪一步了；已经上齐的为 null */
export function pendingState(p: PendingDish, water: boolean, now: number, warnMinutes: number): { text: string; tone: LineTone } | null {
  const m = minsSince(p.createdAt, now);
  const late = !p.hold && (p.status === 'queued' || p.status === 'cooking') && m >= warnMinutes;
  if (p.status === 'queued' && p.hold) return { text: '等叫', tone: 'hold' };
  if (p.status === 'queued') return { text: `${water ? '排队中' : '待做'} ${m} 分钟`, tone: late ? 'late' : 'wait' };
  if (p.status === 'cooking') return { text: `${water ? '制作中' : '在做'} ${m} 分钟`, tone: late ? 'late' : 'wait' };
  // 厨房屏停用、这一单又没出纸单（档口没绑打印机）：系统记了「已出餐」，其实厨房不知道有这道
  if (p.status === 'done' && p.noTicket && !p.servedQty) return { text: '厨房没收到纸单', tone: 'late' };
  if (p.status === 'done') return { text: water ? '待取餐' : (p.servedQty ?? 0) > 0 ? `已上 ${p.servedQty}/${p.quantity}` : '已出餐，待上', tone: 'done' };
  return null;
}

/**
 * 一道菜现在的出品状态（照 demo）：等叫、待做 / 在做 N 分钟、已出餐待上、已上 x/y、已上、已退；水吧的写排队中、制作中、待取餐、已取。
 * 待做、在做超过待催分钟数的标红
 */
export function lineState(l: Line, p: PendingDish | undefined, water: boolean, now: number, warnMinutes: number): { text: string; tone: LineTone } {
  if (l.status === 'voided') return { text: isGiftLine(l) ? '赠送' : '已退', tone: 'void' };
  const own = p && pendingState(p, water, now, warnMinutes);
  if (own) return own;
  const k = l.kitchen?.status;
  if (k === 'served') return { text: water ? '已取' : '已上', tone: 'up' };
  if (k === 'cancelled') return { text: '已退', tone: 'void' };
  if (k === 'done') return { text: water ? '待取餐' : '已出餐，待上', tone: 'done' };
  if (k === 'queued' || k === 'cooking') return { text: k === 'queued' ? '待做' : '在做', tone: 'wait' };
  return { text: '', tone: 'none' };
}

/** 还没出品（等叫、待做、在做）：需求方第 2 条 A 要「直接撤」的那一类 */
export const notOut = (l: Line, p: PendingDish | undefined) =>
  l.status === 'active' && (p ? p.status === 'queued' || p.status === 'cooking' : l.kitchen?.status === 'queued' || l.kitchen?.status === 'cooking');

/**
 * 退菜按柚子现在的分级（DishVoid.tsx、服务端 authorizeLineVoid）：小额（不超过餐饮规则的上限，默认 ¥50）直接退；
 * 有「作废他人或超时明细」的直接退；自己点的、店员自行更正时限内直接退；其余要值班经理及以上当场授权
 */
export type VoidTier = 'small' | 'correct' | 'mine' | 'grant';
export function voidTier(rules: Pick<DiningRules, 'voidFreeCents'> | undefined, amount: number, opts: { correct: boolean; mine: boolean }): VoidTier {
  if (!rules || (rules.voidFreeCents > 0 && amount <= rules.voidFreeCents)) return 'small';
  if (opts.correct) return 'correct';
  if (opts.mine) return 'mine';
  return 'grant';
}

// ───────────── 快捷原因（数字键选） ─────────────

export const VOID_WHY = ['上错菜', '菜品质量', '等太久不要了', '点错了', '客人不要了'] as const;
export const GIFT_WHY = ['等太久，送一道', '菜品有问题，补偿', '生日 / 纪念日', '客户经理招待'] as const;
export const MOVE_WHY = ['客人要求', '换大桌', '位置不合适（空调、过道）', '原桌要维修'] as const;
/** 餐厅第 3 批：自助餐区（后台电子菜单「自助餐」勾的）开的台——菜不收钱、不结账，吃完清台 */
export const BUFFET_MODE_TEXT = '自助：菜不收钱、酒水另收费记手牌，不结账，吃完 F9 清台';
/** 自助桌清台时还有没上的菜、要全部退掉的原因 */
export const BUFFET_VOID_WHY = ['客人吃饱走了', '点多了', '厨房做不出来', '点错了'] as const;
export const CANCEL_WHY = ['开错台', '客人没点就走了', '换到别的桌了'] as const;
export const FIX_WHY = ['桌椅坏了', '漏水 / 空调', '灯坏了', '留给预订'] as const;
export const NOTE_WORDS = ['生日', '不吃辣', '要儿童椅', '有老人，菜做软一点'] as const;
export const PARK_WHY = ['低消没结清，客户经理跟进', '签单，月结'] as const;
export const RETURN_WHY = ['客人还要点，补到低消', '低消没够，回桌继续点'] as const;
/** 餐厅第 4 批：撤销包房结单的原因 */
export const REOPEN_WHY = ['客人还要加菜', '结单按早了，客人还没走'] as const;

// ───────────── 维修的预计恢复时间 ─────────────

/** 快捷项：今天 18:00、明天 10:00、明天 18:00（已经过了的不给）。今天、明天按门店时区（timeZone：页面传 displayTimeZone()） */
export function untilChoices(now: number, timeZone: string): { label: string; at: Date }[] {
  const today = calendarDateOf(now, timeZone);
  const at = (days: number, h: number) => zonedTime(shiftDate(today, days), h, 0, timeZone);
  return [
    { label: '今天 18:00', at: at(0, 18) },
    { label: '明天 10:00', at: at(1, 10) },
    { label: '明天 18:00', at: at(1, 18) },
  ].filter((c) => c.at.getTime() > now);
}

/** 敲的预计恢复时间：「18:30」「今天 18:30」「明天 9:00」「后天 14:00」「2 小时」；看不懂的为 null。钟点按门店时区 */
export function parseUntil(raw: string, now: number, timeZone: string): Date | null {
  const s = toHalfWidth(raw).trim().replace(/：/g, ':');
  const hours = /^(\d{1,2})\s*(个)?小时$/.exec(s);
  if (hours) return new Date(now + Number(hours[1]) * 3_600_000);
  const m = /^(今天|明天|后天)?\s*(\d{1,2})(?::(\d{2}))?\s*(点)?$/.exec(s);
  if (!m) return null;
  const h = Number(m[2]);
  const min = m[3] ? Number(m[3]) : 0;
  if (h > 23 || min > 59 || (!m[3] && !m[4] && !m[1])) return null;
  const today = calendarDateOf(now, timeZone);
  const d = zonedTime(shiftDate(today, m[1] === '明天' ? 1 : m[1] === '后天' ? 2 : 0), h, min, timeZone);
  // 没写哪天、时刻已经过了的：算明天
  return !m[1] && d.getTime() <= now ? zonedTime(shiftDate(today, 1), h, min, timeZone) : d;
}

// ───────────── 原因、预计恢复时间、备注这几问的回车 ─────────────

/**
 * reason：原因必填（需求方第 6、7 条 A）——数字键直接选，空着回车不提交、不默认选第 1 项；
 * until：预计恢复时间必填——数字留在框里，回车时框里只有一个 1–n 才算快捷项（人手敲「18:30」「2 小时」不会被头一个字选走）；
 * optional：选填（桌台备注）——空着回车跳过。三种都要先用 ↑↓ 动过，空着回车才选高亮的那一项。
 */
export type StrictMode = 'reason' | 'until' | 'optional';
export type StrictEnter = { kind: 'pick'; value: string } | { kind: 'text' } | { kind: 'hint'; text: string };
export function strictEnter(mode: StrictMode, text: string, cur: number, options: readonly { value: string }[], fallback = ''): StrictEnter {
  const t = toHalfWidth(text).trim();
  if (mode === 'until' && /^[1-9]$/.test(t) && options[Number(t) - 1]) return { kind: 'pick', value: options[Number(t) - 1]!.value };
  if (t) return { kind: 'text' };
  if (cur >= 0 && options[cur]) return { kind: 'pick', value: options[cur]!.value };
  if (mode === 'optional') return { kind: 'pick', value: fallback };
  const n = options.length;
  if (mode === 'reason') return { kind: 'hint', text: n ? '写原因：按数字键选，或敲至少 2 个字' : '写原因：至少 2 个字' };
  return { kind: 'hint', text: `预计恢复时间要填：${n ? `按 ${n === 1 ? '1' : `1–${n}`} 再回车选，或` : ''}敲时间（例如 18:30、2 小时）` };
}

/** 原因：至少 2 个字，光是数字的不算（按数字键选快捷原因是选项，不是原因） */
export const reasonProblem = (v: string): string | null => {
  const t = v.trim();
  return t.length < 2 || /^\d+$/.test(t) ? '原因至少写 2 个字（或按数字键选一个）' : null;
};

// ───────────── 刷卡 ─────────────

/** 就地问一句在问别的（人数、桌号、原因……）时刷卡不读，提示这一句 */
export const tableSwipePaused = (title: string) => `正在「${title}」，刷卡没有读；先回车或 Esc 结束这一步`;

/**
 * F5 第三步「称呼、会员」敲的（扫的）是什么：会员码（扫码盒扫的小程序会员码，16 或 19 位、8 或 9 开头，空格横线不算，同柚子查找框的 memberCodeOf）、
 * 手机号 / 会员号（查会员）、别的当称呼（最多 16 字）；空的为 null（不改）
 */
export type MemberTerm = { kind: 'code'; code: string } | { kind: 'search'; q: string } | { kind: 'label'; label: string };
export function memberTermOf(raw: string): MemberTerm | null {
  const w = raw.trim();
  if (!w) return null;
  const code = w.replace(/[\s-]/g, '');
  if (MP_CODE.test(code)) return { kind: 'code', code };
  if (/^(\d{4,11}|[A-Za-z]{1,2}\d{3,})$/.test(w)) return { kind: 'search', q: w };
  return { kind: 'label', label: w.slice(0, 16) };
}

/** POS机的交易参考号：6–20 位字母数字（照 demo、新版收银台） */
export const POS_REF_RE = /^[0-9A-Za-z]{6,20}$/;

/** 按芯片号查到的牌能不能当主牌：要有在店的客人 */
export const mainTagProblem = (f: Parameters<typeof tagBlocked>[0]) => tagBlocked(f, '当主牌');
