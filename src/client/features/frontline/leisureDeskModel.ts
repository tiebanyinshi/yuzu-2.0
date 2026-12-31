/**
 * 前端线第三波：休闲娱乐新版（LeisureDeskPage）用的纯函数——台号怎么认、加钟几次、钱怎么算出来的那一句、一小时内有没有预订、
 * 刷到的卡在这一页怎么读（共用部件 deskCard.ts 认出一张牌以后，交给哪一步）。
 * 计费照柚子（@shared/usages 的 usageEstimate / blockUsageFee / usageFee），这里只拼给人看的话，不另算一套价。
 */
import { TAG_CODE_PATTERN } from '@shared/frontdesk';
import { CARD_UID_PATTERN, normalizeCardUid, type TagByCard, type TagCardFound } from '@shared/frontdesk-risk';
import { formatYuan } from '@shared/money';
import type { RoomCard } from '@shared/room-center';
import {
  blockUsageFee,
  durationText,
  MAX_USAGE_NOTE,
  usageEstimate,
  usageFee,
  usageMinutes,
  usagePackageFee,
  usagePackagesText,
  type UsageBoardSpace,
  type UsageDetail,
  type UsagePricePlanView,
} from '@shared/usages';
import { formatTime } from '../../lib/utils';
import { looksLikeScan, noGuestReason, swipePaused } from './deskTagText';

export type Space = UsageBoardSpace;
export type Pricing = NonNullable<UsageDetail['pricing']>;
/**
 * 卡片的五种样子（照房态的四色：空闲绿、在用蓝、待清黄、维修红；待查湖蓝）。
 * 待清（开单即占用的台结束以后房态记的）照柚子能开台（openUsageTx 不拦），只是提醒一下还没收拾；
 * 待查（店主 2026-12-14：清洁完成以后等查房员看）一样能开台，只是提醒一下还没查。
 */
export type DeskStatus = 'free' | 'in_use' | 'dirty' | 'inspect' | 'maintenance';

/**
 * 台位改房态（店主 2026-12-15：台位用完只能待清，改不了状态）。12-10 起台位不在房态页上（docs/CRM_ROOM_FLOW.md 第 20 节），
 * 清洁完成、维修这些就在台位页做（接口照房态中心的，权限照房态：客房打扫、维修）：
 *   F9 收拾好了——待清 → 清洁完成（台位直接空闲，不走待查）、待查 → 查房完成、维修 → 恢复使用；F10 标待清（空闲、待查）；F11 维修（不在用的）
 */
export type TableStateKey = 'F9' | 'F10' | 'F11';
export type TableStateAction = 'cleaned' | 'inspected' | 'restore' | 'dirty' | 'maintenance';
export interface TableStateAct {
  key: TableStateKey;
  name: string;
  /** 能做时调哪个房态接口；不能做的为 null */
  action: TableStateAction | null;
  on: boolean;
  why: string;
}
const HOUSEKEEP_WHY = '要「客房打扫、维修」权限';
export function tableStateActs(st: DeskStatus, canHousekeep: boolean): TableStateAct[] {
  const act = (key: TableStateKey, name: string, action: TableStateAction | null, why: string): TableStateAct => ({
    key,
    name,
    action: action && canHousekeep ? action : null,
    on: !!action && canHousekeep,
    why: action ? HOUSEKEEP_WHY : why,
  });
  const done: [string, TableStateAction | null] =
    st === 'dirty' ? ['清洁完成', 'cleaned'] : st === 'inspect' ? ['查房完成', 'inspected'] : st === 'maintenance' ? ['恢复使用', 'restore'] : ['清洁完成', null];
  return [
    act('F9', done[0], done[1], st === 'in_use' ? '在用的台结束计时以后才收拾' : '待清、待查、维修的台才用得上'),
    act('F10', st === 'inspect' ? '标回待清' : '标待清', st === 'free' || st === 'inspect' ? 'dirty' : null, '空闲、待查的台才能标待清'),
    act('F11', st === 'maintenance' ? '改维修信息' : '维修', st === 'in_use' ? null : 'maintenance', '在用的台结束计时以后才能设维修'),
  ];
}

/** 「刚刚」角标留多久（原型 wkLast：2 分钟） */
export const JUST_MS = 2 * 60_000;
/** 一小时内有预订：开台前问一句（柚子 openUsageTx 按这个时长拦 SPACE_BOOKED） */
export const BOOKED_SOON_MS = 60 * 60_000;

/**
 * 输进来的是不是某一台的台号：先认完全一样的（NB03），再认字母一样、数字一样的（nb3、zq1 → ZQ01）。
 * 台号和手牌号长得像（都是字母加数字），先认台号，认不出来再当手牌。
 */
export function matchSpace(raw: string, spaces: Space[]): Space | null {
  const t = raw.trim().toUpperCase().replace(/\s+/g, '');
  if (!t) return null;
  const exact = spaces.find((s) => s.code.toUpperCase() === t);
  if (exact) return exact;
  const m = /^([A-Z]*)0*(\d+)$/.exec(t);
  if (!m) return null;
  return (
    spaces.find((s) => {
      const n = /^([A-Z]*)0*(\d+)$/.exec(s.code.toUpperCase());
      return !!n && n[1] === m[1] && Number(n[2]) === Number(m[2]);
    }) ?? null
  );
}

/**
 * 起步以后加了几次钟（不足一个计费单位按一个，照 blockUsageFee）。
 * 只有「基础价 + 加钟」的计费（有 extraPrice）才有加钟：柚子 chargeUsage 只在这时记「加钟」那一行；
 * 按单位计费的（每 30 分钟 ¥29 那种）账单上只有一行，不算加钟，返回 0。
 */
/**
 * 台位卡片第二行与「选中的这一台」的名称：只写台的类型（「PS5游戏机」），不写「PS5游戏机1号」、楼层（店主 2026-12-12「显示的房间信息太多余了，
 * 只需要写『PS5游戏机』即可」，docs/CRM_ROOM_FLOW.md 第 40 节）；没写类型的用台的名字（与台号一样的不写）
 */
export const stationTypeText = (s: Pick<Space, 'code' | 'businessType' | 'displayName'>) => s.businessType || (s.displayName && s.displayName !== s.code ? s.displayName : '');

export function extraSteps(minutes: number, p: Pick<Pricing, 'minMinutes' | 'stepMinutes' | 'extraPrice' | 'hourPrice' | 'packages' | 'packageOnly'>): number {
  // 按套餐收的（3d-4）：套餐以后接着收的几段
  const pkg = usagePackageFee(minutes, p, p.hourPrice);
  if (pkg) return pkg.tailSteps;
  if (p.extraPrice == null) return 0;
  return minutes > p.minMinutes ? Math.ceil((minutes - p.minMinutes) / p.stepMinutes) : 0;
}

/** 结束以后账单上记几行（照 chargeUsage）：有加钟价的分基础一行、加钟一行；按单位计费的一行 */
export function billLinesText(p: Pick<Pricing, 'extraPrice' | 'packages' | 'packageOnly'> | null | undefined): string {
  if (!p) return '这一类没设计费，不挂钱';
  if (p.packages?.length && p.packageOnly) return '账单上套餐记一行';
  if (p.packages?.length) return '够了套餐价按套餐记一行（套餐以后接着收的另一行），不够按时长记';
  return p.extraPrice != null ? '账单上基础一行、加钟一行' : '账单上记一行';
}

/** 按现在结束是怎么算的：「基础 2 小时 ¥39.00 + 加钟 1 × ¥19.90」或「3 × ¥29.00（每 30 分钟）」；开台费另加 */
export function formulaAt(minutes: number, p: Pricing): string {
  const open = p.openFee > 0 ? ` + 开台费 ${formatYuan(p.openFee)}` : '';
  const pkg = usagePackageFee(minutes, p, p.hourPrice);
  if (pkg) return `${usagePackagesText(pkg.packages)} ${formatYuan(pkg.packageAmount)}${pkg.tailSteps ? ` + 加钟 ${pkg.tailSteps} × ${formatYuan(pkg.tailUnit)}` : ''}${open}`;
  if (p.extraPrice != null) {
    const f = blockUsageFee(minutes, p, p.hourPrice, p.extraPrice);
    return `基础 ${durationText(p.minMinutes)} ${formatYuan(p.hourPrice)}${f.extraSteps ? ` + 加钟 ${f.extraSteps} × ${formatYuan(p.extraPrice)}` : ''}${open}`;
  }
  const f = usageFee(minutes, p, p.hourPrice);
  return `${f.steps} × ${formatYuan(f.unitPrice)}（每 ${p.stepMinutes} 分钟）${open}`;
}

/**
 * 结束了的使用单是怎么算的：按挂上去的计费分钟数，用现在的价目拼一句；拼出来的钱和实际挂的对不上（价目后来改过）就不写算式。
 */
export function closedFormula(u: UsageDetail): string {
  const p = u.pricing;
  if (!u.fee || !p) return '';
  const minutes = u.fee.chargedMinutes;
  // 与结束时同一个算法（按时长、或套餐，3d-4）
  if (usageEstimate(minutes, { ...p, openFee: 0 }) !== u.fee.amount) return '';
  return formulaAt(minutes, { ...p, openFee: u.fee.openFee });
}

/** 今天的预订在一小时以内（照柚子：这时现场开台要确认占用，记进审计） */
export function bookedSoon(room: RoomCard | undefined, now: number): boolean {
  const b = room?.booking;
  if (!b) return false;
  return new Date(b.startsAt).getTime() - now < BOOKED_SOON_MS && new Date(b.endsAt).getTime() > now;
}

/** 「开哪一台」里的一台：soon 是快到预约了（开以前要先确认占用） */
export interface OpenPick {
  space: Space;
  sub: string;
  soon: boolean;
}

/**
 * 刷手牌以后「开哪一台」：空台按什么先后列、每一台下面写什么。收拾好的在前，第一台写「推荐」；待清、待查的（照样能开）在后；
 * 快到预约的再往后、不推荐，写几点有预约——和开台时问「确认占用」同一个口径（bookedSoon，或门店系统刚说过有预约的 refused）；
 * 别处正在开的最后，写着是谁。都照样能选；离预约还有一小时以上的照常排，也写几点有预约。
 * 原来排先后没看预约：21:00 有人约的台，20:34 刷手牌照样排第一、写「最近的空台（推荐）」（试营业前排查，2026-12-31）
 */
export function openPicks(
  free: readonly Space[],
  o: { room: (s: Space) => RoomCard | undefined; status: (s: Space) => DeskStatus; held: (s: Space) => string | undefined; refused: (s: Space) => boolean; now: number },
): OpenPick[] {
  const list = free.map((space) => {
    const b = o.room(space)?.booking;
    const st = o.status(space);
    const held = o.held(space);
    const soon = bookedSoon(o.room(space), o.now) || o.refused(space);
    return {
      space,
      soon,
      held,
      state: st === 'dirty' ? '待清，还没收拾' : st === 'inspect' ? '待查' : '',
      booked: b && new Date(b.endsAt).getTime() > o.now ? `${formatTime(b.startsAt)} 有预约` : soon ? '一小时内有预约' : '',
      rank: held ? 4 : (soon ? 2 : 0) + (st === 'free' ? 0 : 1),
    };
  });
  list.sort((a, b) => a.rank - b.rank);
  return list.map((x, i) => {
    const best = i === 0 && x.rank === 0 ? '最近的空台（推荐）' : '';
    const sub = x.held ?? ((x.soon ? [x.booked, x.state] : [best || x.state, x.booked]).filter(Boolean).join('，') || '空闲');
    return { space: x.space, sub, soon: x.soon };
  });
}

/** 「开哪一台」那一句：第一台也快到预约的（别的空台都没有了）先说清，开以前还会问一句 */
export const openPickPrompt = (picks: readonly OpenPick[]) =>
  `开哪一台？回车开第一台（${picks[0]?.soon ? '空台都快到预约的时间了，会先问一句' : '最近的空台'}）${picks.length > 9 ? '；后面的敲台号' : ''}`;

// ───────────── 开台备注、结束那一问（新老页面合并补的，docs/FRONTLINE_MERGE.md：照旧版的开单框、结束框） ─────────────

/** 计费在后台哪里设（照旧版开单框、服务端 USAGE_PRICE_ITEM 的说法） */
export const USAGE_RULES_PLACE = '后台「房间 → 规则 → 派对房等」';

/**
 * 这一类结束时不按时长收钱的原因和去哪设：没设计费的结束不收费；设了计费、但项目停用了或没有价格的（看板上 pricing 为空），
 * 结束会被服务端拦下（USAGE_PRICE_ITEM），不能写成「不收费」。canSetup：店主（settings.manage）另写「按价目表一键建」
 */
export function noFeeText(s: { businessType: string; priced: boolean }, _canSetup = false): string {
  if (s.priced) return `${s.businessType}的计费项目停用了或没有价格，结束会被拦下：请店主到${USAGE_RULES_PLACE}改计费`;
  return `${s.businessType}还没有设定计费，结束不收费；要按时长收，请店主在${USAGE_RULES_PLACE}设计费项目`;
}

/** 照价格表收的台（JG59，不看「新房费计价」开关）一句：「照价格表：按小时，起开 ¥19/1 小时，之后每小时 ¥59.9」；价格表写不收的写不收 */
export const pricePlanSay = (v: UsagePricePlanView) => (v.mode === 'free' ? '价格表写的是不收，结束不挂房费' : `照价格表：${v.text}`);

/** 开台前问的那一句备注（选填，直接回车不写）；这一类结束不按时长收钱的，在这里写清楚去哪设（旧版开单框的提醒） */
export function noteAsk(t: Space, tag: string, canSetup: boolean) {
  return {
    title: `开台 · ${t.code} · 手牌 ${tag}`,
    prompt: `备注（选填，例如 生日会、等朋友），直接回车不写、开台${t.pricePlan ? `\n${pricePlanSay(t.pricePlan)}` : t.pricing ? '' : `\n${noFeeText(t, canSetup)}`}`,
    placeholder: '备注，回车开台',
    fallback: '',
  };
}

/**
 * 备注能不能用（能用为 null）：最多 MAX_USAGE_NOTE 个字（服务端同样拦）；像刷到的卡号的不当备注（问备注时键盘式读卡器慢慢打进来的）。
 * 短的数字、时间、带空格的照样能写（「30」「18:30」「8888」「KTV 3」）
 */
export function usageNoteProblem(raw: string): string | null {
  const t = raw.trim();
  if (t.length > MAX_USAGE_NOTE) return `备注最多 ${MAX_USAGE_NOTE} 字`;
  if (noteLooksLikeScan(t)) return '这像是刷到的卡号，不是备注';
  return null;
}

/**
 * 备注里只拦读卡器真打得出来的：带字母的牌号（A8071），或 8 位以上的芯片号（12345678、04:A1:B2:C3，可带冒号、横线隔开）。
 * 撤单原因那种 looksLikeScan 对备注太严：「18:30」「8888」（手机尾号）「VIP2」「KTV 3」旧版都能写，这里也不拦（#146 审查）
 */
function noteLooksLikeScan(t: string): boolean {
  if (/^[A-Za-z]{1,2}\d{1,5}$/.test(t)) return true;
  if (!/^[0-9A-Za-z]+(?:[:-][0-9A-Za-z]+)*$/.test(t) || !/\d/.test(t)) return false;
  const uid = normalizeCardUid(t);
  return uid.length >= 8 && CARD_UID_PATTERN.test(uid);
}

type EndUsage = Pick<UsageDetail, 'guests' | 'note' | 'tagCode' | 'businessType' | 'priced' | 'price'>;
/**
 * 结束计时那一问：几个人、收费项目、按现在结束怎么算（照旧版结束框）；没设计费的提醒场次费另到收银台挂；有备注的写上。
 * 返回那一句和「结束」那一项的字
 */
export function endAsk(u: EndUsage, p: Pricing | null, minutes: number): { prompt: string; label: string; sub: string } {
  const note = u.note ? `；备注 ${u.note}` : '';
  // JG59：照价格表开的台照开单那一刻的价格表算（服务端算好的，到取回那一刻），不看规则页的计费
  if (u.price) {
    if (u.price.mode === 'free') return { prompt: `${u.guests} 人 · ${durationText(minutes)}：价格表写的是不收，结束不挂房费${note}`, label: '结束（不收费）', sub: '价格表写的是不收' };
    const amt = u.price.amount;
    return {
      prompt: `${u.guests} 人 · ${minutes} 分钟：照价格表 ${u.price.text ?? '算不了，请值班经理核对价格表'}，挂到手牌，最后在收银台一起结${note}`,
      label: amt === null ? '结束，照价格表挂到手牌' : `结束，挂到手牌约 ${formatYuan(amt)}`,
      sub: '按确认那一刻计时，照价格表算，挂一行房费',
    };
  }
  if (p) {
    const est = usageEstimate(minutes, p);
    return {
      prompt: `${u.guests} 人 · ${p.itemName}：${minutes} 分钟：${formulaAt(minutes, p)} = ${formatYuan(est)}，挂到手牌，最后在收银台一起结${note}`,
      label: `结束，挂到手牌 ${formatYuan(est)}`,
      sub: `按确认那一刻计时；${billLinesText(p)}`,
    };
  }
  if (u.priced) return { prompt: `${u.guests} 人 · ${durationText(minutes)}：${noFeeText(u)}${note}`, label: '结束', sub: '计费改好以前结束会被拦下' };
  return {
    prompt: `${u.guests} 人 · ${durationText(minutes)}：这一类没设计费，结束不收费。场次费等请确认已在收银台挂到手牌 ${u.tagCode} 的账单上${note}`,
    label: '结束（不收费）',
    sub: '场次费另到收银台挂',
  };
}

/** 用了多久：和计费的分钟数不一样的（起步 2 小时、按单位进位）两样都写，原来只写计费的，玩了 5 分钟也写 120 分钟 */
export function playedText(d: UsageDetail, now: number): string {
  const used = usageMinutes(d, now);
  return d.fee && d.fee.chargedMinutes !== used ? `用了 ${used} 分钟，按 ${d.fee.chargedMinutes} 分钟收` : `${used} 分钟`;
}

/** 结束以后「刚刚」写的：挂了多少；没设计费、没挂钱的提醒场次费到收银台挂（tone warn） */
export function endedSay(d: UsageDetail, now: number): { title: string; body: string; tone: 'ok' | 'warn' } {
  if (d.fee) {
    return {
      title: `${d.spaceCode} 结束了：${playedText(d, now)} ${formatYuan(d.fee.amount + d.fee.openFee)}，挂到手牌 ${d.tagCode}`,
      body: `收银台可以接着给手牌 ${d.tagCode} 结账了 · 使用单 ${d.usageNo}`,
      tone: 'ok',
    };
  }
  return {
    title: `${d.spaceCode} 结束了：用了 ${durationText(usageMinutes(d, now))}，不收费`,
    body: `没设计费，没挂钱：场次费等请到收银台挂到手牌 ${d.tagCode} · 使用单 ${d.usageNo}`,
    tone: 'warn',
  };
}

/** 使用单是怎么结束的（今天结束的那一栏） */
export function closeKindText(u: UsageDetail): string {
  if (u.status === 'cancelled' || u.closeKind === 'cancel') return '撤单 不收费';
  if (u.closeKind === 'checkout') return '使用人结账时结束';
  if (u.closeKind === 'visit_cancel') return '撤销来访时结束';
  return u.fee ? '已挂到手牌' : '结束，不收费';
}

// ───────────── 刷卡（需求方 2026-12-01：敲手牌号的地方都认刷卡；共用部件 deskCard.ts 的 useDeskCardSwipe） ─────────────

/**
 * 按芯片号查到的牌能不能在这一页开台、结束：要有在店的客人（柚子 openUsageTx 按在店的来访开单，没有的拦 TAG_NOT_IN_STORE）；能用为 null。
 * 只看芯片号查到的那一张：敲牌号、扫印着牌号的码照旧交给服务端核对（O-7）
 */
export function leisureCardProblem(f: TagCardFound): string | null {
  return f.visit ? null : `${noGuestReason(f)}，不能开台`;
}

/**
 * 按芯片号查手牌：查绑定的接口要前台「查看在店手牌与手牌账单」（frontdesk.read）；这一页只能看的岗位（客房打扫、维修，前台结账）不一定有。
 * 没有时像牌号的（扫了印着牌号的码、很快地敲了牌号）照样当牌号，其余写明是权限的事（照点单的 orderCardLookup）
 */
export function leisureCardLookup(canLookup: boolean, lookup: (uid: string) => Promise<TagByCard>) {
  return (uid: string): Promise<TagByCard> => {
    if (canLookup) return lookup(uid);
    if (TAG_CODE_PATTERN.test(normalizeCardUid(uid))) return Promise.resolve({ found: false, cardUid: uid });
    return Promise.reject(new Error('你的岗位查不了芯片号：要前台「查看在店手牌与手牌账单」的权限'));
  };
}

/** 撤单原因、备注不收读卡器打进来的；问的不是手牌（开哪一台、确认占用、结束、撤单原因、一键建……）时滴卡不读 */
export { looksLikeScan, swipePaused as leisureSwipePaused };

/**
 * 刷到一张牌（共用部件已经查过绑定、去过重）以后这一页做什么：
 *   · fill：正在问「刷客人的手牌」（选中空台回车以后）——填进去，开台；
 *   · busy：这一次操作正在处理另一张手牌（问开哪一台、确认占用、结束、撤单原因，或正在提交）——不读，提示 text；
 *   · swipe：没在做别的——等于敲了这个牌号回车（在用的问结束，没在用的问开哪一台）。
 * 同一次操作里再刷正在处理的这一张，共用部件按 isDuplicate 先拦下「X 本次已刷」，到不了这里
 */
export type LeisureSwipeRoute = { kind: 'fill' } | { kind: 'busy'; text: string } | { kind: 'swipe' };
export function leisureSwipeRoute(s: { askTitle: string | null; askingTag: boolean; flowTag: string | null }): LeisureSwipeRoute {
  if (s.askTitle !== null && s.askingTag) return { kind: 'fill' };
  if (s.askTitle !== null) return { kind: 'busy', text: swipePaused(s.askTitle) };
  if (s.flowTag) return { kind: 'busy', text: `正在给手牌 ${s.flowTag} 开台或结束，刷卡没有读；等这一步做完再刷` };
  return { kind: 'swipe' };
}
