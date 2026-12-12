/**
 * 前端线第三波：休闲娱乐新版（LeisureDeskPage）用的纯函数——台号怎么认、加钟几次、钱怎么算出来的那一句、一小时内有没有预订、
 * 刷到的卡在这一页怎么读（共用部件 deskCard.ts 认出一张牌以后，交给哪一步）。
 * 计费照柚子（@shared/usages 的 usageEstimate / blockUsageFee / usageFee），这里只拼给人看的话，不另算一套价。
 */
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import { CARD_UID_PATTERN, normalizeCardUid, type TagByCard, type TagCardFound } from '@shared/frontdesk-risk';
import { formatYuan } from '@shared/money';
import type { RoomCard } from '@shared/room-center';
import { blockUsageFee, durationText, MAX_USAGE_NOTE, usageEstimate, usageFee, usageMinutes, type UsageBoardSpace, type UsageDetail } from '@shared/usages';

export type Space = UsageBoardSpace;
export type Pricing = NonNullable<UsageDetail['pricing']>;
/**
 * 卡片的四种样子（照房态的四色：空闲绿、在用蓝、待清黄、维修红）。
 * 待清（开单即占用的台结束以后房态记的）照柚子能开台（openUsageTx 不拦），只是提醒一下还没收拾。
 */
export type DeskStatus = 'free' | 'in_use' | 'dirty' | 'maintenance';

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

export function extraSteps(minutes: number, p: Pick<Pricing, 'minMinutes' | 'stepMinutes' | 'extraPrice'>): number {
  if (p.extraPrice == null) return 0;
  return minutes > p.minMinutes ? Math.ceil((minutes - p.minMinutes) / p.stepMinutes) : 0;
}

/** 结束以后账单上记几行（照 chargeUsage）：有加钟价的分基础一行、加钟一行；按单位计费的一行 */
export function billLinesText(p: Pick<Pricing, 'extraPrice'> | null | undefined): string {
  if (!p) return '这一类没设计费，不挂钱';
  return p.extraPrice != null ? '账单上基础一行、加钟一行' : '账单上记一行';
}

/** 按现在结束是怎么算的：「基础 2 小时 ¥39.00 + 加钟 1 × ¥19.90」或「3 × ¥29.00（每 30 分钟）」；开台费另加 */
export function formulaAt(minutes: number, p: Pricing): string {
  const open = p.openFee > 0 ? ` + 开台费 ${formatYuan(p.openFee)}` : '';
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
  if (p.extraPrice != null) {
    const f = blockUsageFee(minutes, p, p.hourPrice, p.extraPrice);
    if (f.amount !== u.fee.amount) return '';
  } else if (usageFee(minutes, p, p.hourPrice).amount !== u.fee.amount) return '';
  return formulaAt(minutes, { ...p, openFee: u.fee.openFee });
}

/** 今天的预订在一小时以内（照柚子：这时现场开台要确认占用，记进审计） */
export function bookedSoon(room: RoomCard | undefined, now: number): boolean {
  const b = room?.booking;
  if (!b) return false;
  return new Date(b.startsAt).getTime() - now < BOOKED_SOON_MS && new Date(b.endsAt).getTime() > now;
}

// ───────────── 开台备注、结束那一问（新老页面合并补的，docs/FRONTLINE_MERGE.md：照旧版的开单框、结束框） ─────────────

/** 计费在后台哪里设（照旧版开单框、服务端 USAGE_PRICE_ITEM 的说法） */
export const USAGE_RULES_PLACE = '后台「客房 → 派对房等」';

/**
 * 这一类结束时不按时长收钱的原因和去哪设：没设计费的结束不收费；设了计费、但项目停用了或没有价格的（看板上 pricing 为空），
 * 结束会被服务端拦下（USAGE_PRICE_ITEM），不能写成「不收费」。canSetup：店主（settings.manage）另写「按价目表一键建」
 */
export function noFeeText(s: { businessType: string; priced: boolean }, canSetup = false): string {
  if (s.priced) return `${s.businessType}的计费项目停用了或没有价格，结束会被拦下：请店主到${USAGE_RULES_PLACE}改计费`;
  return `${s.businessType}还没有设定计费，结束不收费；要按时长收，请店主在${USAGE_RULES_PLACE}设计费项目${canSetup ? '，或点页头「按价目表一键建」' : ''}`;
}

/** 撤单原因、备注像不像读卡器打进来的（牌号或芯片号：只有字母数字、没有别的字） */
export const looksLikeScan = (raw: string) => {
  const t = raw.trim();
  return TAG_CODE_PATTERN.test(normalizeTagCode(t)) || (/^[0-9A-Za-z:\-\s]+$/.test(t) && /\d/.test(t) && CARD_UID_PATTERN.test(normalizeCardUid(t)));
};

/** 开台前问的那一句备注（选填，直接回车不写）；这一类结束不按时长收钱的，在这里写清楚去哪设（旧版开单框的提醒） */
export function noteAsk(t: Space, tag: string, canSetup: boolean) {
  return {
    title: `开台 · ${t.code} · 手牌 ${tag}`,
    prompt: `备注（选填，例如 生日会、等朋友），直接回车不写、开台${t.pricing ? '' : `\n${noFeeText(t, canSetup)}`}`,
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

type EndUsage = Pick<UsageDetail, 'guests' | 'note' | 'tagCode' | 'businessType' | 'priced'>;
/**
 * 结束计时那一问：几个人、收费项目、按现在结束怎么算（照旧版结束框）；没设计费的提醒场次费另到收银台挂；有备注的写上。
 * 返回那一句和「结束」那一项的字
 */
export function endAsk(u: EndUsage, p: Pricing | null, minutes: number): { prompt: string; label: string; sub: string } {
  const note = u.note ? `；备注 ${u.note}` : '';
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

/** 结束以后「刚刚」写的：挂了多少；没设计费、没挂钱的提醒场次费到收银台挂（tone warn） */
export function endedSay(d: UsageDetail, now: number): { title: string; body: string; tone: 'ok' | 'warn' } {
  if (d.fee) {
    return {
      title: `${d.spaceCode} 结束了：${d.fee.chargedMinutes} 分钟 ${formatYuan(d.fee.amount + d.fee.openFee)}，挂到手牌 ${d.tagCode}`,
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
  if (f.visit) return null;
  const code = f.tag.code;
  if (f.state === 'inactive') return `手牌 ${code} 已停用，没有在店的客人，不能开台`;
  if (f.state === 'locked') return `手牌 ${code} 已锁定（${f.tag.lockReason ?? '原因未填'}），没有在店的客人，不能开台`;
  return `手牌 ${code} 没有在店的客人（还没发出去：先在发卡台接待发牌），不能开台`;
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

/** 问的不是手牌（开哪一台、确认占用、结束、撤单原因、一键建……）时滴卡：不读，只提示这一句 */
export const leisureSwipePaused = (title: string) => `正在「${title}」这一步，刷卡没有读，卡号也没有打进框里；先回车或 Esc 结束这一步再刷`;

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
  if (s.askTitle !== null) return { kind: 'busy', text: leisureSwipePaused(s.askTitle) };
  if (s.flowTag) return { kind: 'busy', text: `正在给手牌 ${s.flowTag} 开台或结束，刷卡没有读；等这一步做完再刷` };
  return { kind: 'swipe' };
}
