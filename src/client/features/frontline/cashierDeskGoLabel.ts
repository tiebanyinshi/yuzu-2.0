/**
 * 收银改版第一批（店主 2026-12-13 采纳的方案，docs/CASHIER_REVAMP.md 第 14 节）：结账区的大按钮写这一下做什么。
 * 店主 12-13 又说「按钮上的文字太多了」：按钮只写动作（2–6 个字），收多少写在上面的大字，谁走看左栏的勾和大字上面那行，不在按钮上再写一遍（CX83）。
 * 办不了是灰的，原因写在大字上面、旁边给「去办」按钮。只管算字，状态都在 CashierDeskPage 里。
 */
import type { CheckoutPreview } from '@shared/checkout';
import type { TeamLeavePlan } from '@shared/group-reception';
import type { Mate } from './cashierDeskModel';

export interface GoLabel {
  /** 大按钮上的字（F12 另画） */
  text: string;
  /** 灰掉不能点（F12 照旧会提示原因） */
  off: boolean;
  /** 大字的金额要不要显示：一张都没勾时不显示，免得以为要收这个数 */
  amount: boolean;
}

/** 牌号几张：一张写牌号，两张写「A、B」，再多写「N 张」 */
export function codesText(codes: readonly string[]): string {
  if (codes.length <= 2) return codes.join('、');
  return `${codes.length} 张`;
}

/**
 * 主手牌自己要先走、团里别人还在店：除了「也勾上」「先让他们走」，还能把主手牌换给留下的一位；换完这张照普通团员离场，该主手牌付的转给新主手牌
 * （试营业前排查，2026-12-31：原来没提，只好让全团先走）。换主手牌在发卡台「团队」页签「已发的牌」那一排，按钮叫「设为主手牌」，
 * 要「接待发牌、同行绑牌、挂账、换牌」（frontdesk.operate）
 */
export const swapMasterHint = (code?: string) => `${code ? `${code} ` : '主手牌'}要先走：先在发卡台「团队」给留下的那张点「设为主手牌」`;

/** 团里的（不算并进来的）都在这次里，并且有主手牌 */
function wholeTeam(mates: readonly Mate[], payIds: readonly number[]): boolean {
  const team = mates.filter((m) => !m.merged);
  return team.some((m) => m.master) && team.every((m) => payIds.includes(m.visitId));
}

export function goLabelOf(o: {
  /** 有打开的手牌、还没结 */
  open: boolean;
  /** 不能结账的原因（deskBlockOf）；没有是 null */
  block: string | null;
  /** CX82：只勾了团员走团员离场时的核对（还在取是 loading）；照常结账为 null。按钮都叫「结账」（CX89），这里只看是不是还在取 */
  leave: TeamLeavePlan | 'loading' | null;
  mates: readonly Mate[];
  payIds: readonly number[];
  /** 买单不离场的几张牌号（CX11） */
  stayCodes: readonly string[];
  /** 代付离场（店主 2026-12-16）：只勾了由别人代付的，不收钱先走 */
  payBy?: boolean;
}): GoLabel {
  if (!o.open) return { text: '结账', off: true, amount: false };
  const stayOnly = o.payIds.length === 0 && o.stayCodes.length > 0;
  if (o.payIds.length === 0 && !stayOnly) return { text: '先勾要走的人', off: true, amount: false };
  // CX89（店主 12-13「团队非主手牌的其他人可以正常买单离场」）：只勾了团员也叫「结账」，和普通买单一样；收的只是他自己付的
  if (o.payBy) return { text: o.block ? '还不能走' : '代付离场', off: !!o.block, amount: true };
  if (o.block && !stayOnly) return { text: '还不能结', off: true, amount: true };
  if (stayOnly) return { text: '买单不离场', off: false, amount: true };
  return { text: wholeTeam(o.mates, o.payIds) ? '全团结账' : '结账', off: false, amount: true };
}

/**
 * 一张牌一个数（收银改版第一批）：左栏、中栏区块头、小票每张的抬头都写这个——结账核对的应收减掉单项打折与团队套餐抵掉的
 * （amount 照原价算、套餐 1 份成交价已算进去，抵掉的在 lineDiscount 里）。原来左栏、小票写 amount，套餐内的门票、项目按原价又算了一遍
 */
export function cardDueOf(x: { amount: number; lineDiscount?: number }): number {
  return x.amount - (x.lineDiscount ?? 0);
}

/**
 * 左栏、中栏区块头每张写的数（#482）：核对里有这张就是 cardDueOf；核对还在取（刚打开一组、勾选变了）为 null，页面先放占位，
 * 不先写不含门票的账单数、取回来再跳；没在取（出错、停了）才退回账单数
 */
export function nowAmountOf(check: { data?: Pick<CheckoutPreview, 'visits'>; isFetching: boolean }, visitId: number, billAmount: number | undefined): number | null {
  const row = check.data?.visits.find((x) => x.visitId === visitId);
  if (row) return cardDueOf(row);
  return check.isFetching ? null : (billAmount ?? null);
}
