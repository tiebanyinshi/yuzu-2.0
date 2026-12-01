/**
 * 收银台（CashierDeskPage）用到的纯数据和纯函数：类型、常量、次卡分配、风险手牌、速查、收款行的叫法。
 * 都不碰组件状态，要用的东西从参数传进来。
 */
import { CHECKOUT_METHOD_LABELS, type CheckoutMethod, type CheckoutPreview, type CheckoutSummary, type CouponPlatform } from '@shared/checkout';
import { allocateCountCards } from '@shared/count-cards';
import { tagBlockedText, TAG_SERVICE_LABELS, ZONE_LABELS, type BoardTag } from '@shared/frontdesk';
import { overstayOf } from '@shared/frontdesk-risk';
import type { ServiceItem } from '@shared/types';
import { stayMinutes } from '../frontdesk/queries';

/**
 * 命令（照 demo 收银台的顺序与键位）：前 12 个在 F1–F12 上，其余在「更多」和「/」命令里。
 * st：ok = 已接上；todo = 柚子有现成接口、新版面还没接（收银台功能对照表「我来补」）；wait = 要等主线加接口。
 */
type CmdState = 'ok' | 'todo' | 'wait';
export const CMDS: { id: string; name: string; key: string; st: CmdState }[] = [
  { id: 'member', name: '会员', key: 'F1', st: 'ok' },
  { id: 'promo', name: '促销', key: 'F2', st: 'wait' },
  { id: 'discount', name: '打折', key: 'F3', st: 'ok' },
  { id: 'reduce', name: '减免', key: 'F4', st: 'ok' },
  { id: 'comp', name: '赠送', key: 'F5', st: 'ok' },
  { id: 'price', name: '改价', key: 'F6', st: 'ok' },
  { id: 'proxy', name: '代付', key: 'F7', st: 'ok' },
  { id: 'prepay', name: '预付 / 押金', key: 'F8', st: 'ok' },
  { id: 'print', name: '打单', key: 'F9', st: 'ok' },
  { id: 'layout', name: '布局', key: 'F10', st: 'ok' },
  { id: 'coupon', name: '团购券', key: 'F11', st: 'ok' },
  { id: 'checkout', name: '结账', key: 'F12', st: 'ok' },
  { id: 'single', name: '单独结账', key: '', st: 'ok' },
  { id: 'together', name: '合并结账', key: '', st: 'ok' },
  { id: 'void', name: '退项', key: 'Del', st: 'ok' },
  { id: 'undo', name: '操作记录', key: 'Ctrl Z', st: 'ok' },
  { id: 'history', name: '历史账单', key: '', st: 'ok' },
  { id: 'risk', name: '风险手牌', key: '', st: 'ok' },
  { id: 'add', name: '补单', key: '', st: 'ok' },
  { id: 'buy', name: '买角', key: '', st: 'ok' },
  { id: 'merge', name: '并单', key: '', st: 'ok' },
  { id: 'remove', name: '移除手牌', key: '', st: 'ok' },
  { id: 'note', name: '备注', key: '', st: 'ok' },
  { id: 'swap', name: '换手牌', key: '', st: 'ok' },
  { id: 'move', name: '转项', key: '', st: 'ok' },
  { id: 'ticket', name: '改票种', key: '', st: 'ok' },
  { id: 'deposit', name: '押金', key: '', st: 'ok' },
  { id: 'away', name: '锁牌外出', key: '', st: 'ok' },
  { id: 'stay', name: '买单不离场', key: '⇧空格', st: 'wait' },
  { id: 'benefit', name: '权益', key: '', st: 'ok' },
  { id: 'complain', name: '客诉', key: '', st: 'ok' },
  { id: 'care', name: '关照', key: '', st: 'ok' },
  { id: 'refund', name: '退预付 / 退押金', key: '', st: 'ok' },
  { id: 'round', name: '抹零', key: '', st: 'ok' },
  { id: 'log', name: '操作日志', key: '', st: 'todo' },
  { id: 'handover', name: '交班', key: '', st: 'ok' },
  { id: 'service', name: '服务费', key: '', st: 'wait' },
  { id: 'fee', name: '附加费', key: '', st: 'wait' },
  { id: 'lock', name: '锁单', key: '', st: 'wait' },
  { id: 'unlock', name: '解锁', key: '', st: 'wait' },
  { id: 'approve', name: '审批中心', key: '', st: 'wait' },
];
/** 风险手牌里「挂账多」的门槛（分）：柚子现在是后台可改的，新版面先按 ¥2,000，接后台参数时再换 */
const RISK_AMOUNT_CENTS = 200_000;
/** 收款方式（照 demo 的顺序）：↑↓ 换，回车收 */
export const PAY_METHODS = [
  { id: 'scan', label: '扫码支付' },
  { id: 'cash', label: '人民币现金' },
  { id: 'wallet', label: '会员卡' },
  { id: 'hkd', label: '港元' },
  { id: 'pos1', label: '星POS' },
  { id: 'pos2', label: '建行支付' },
  { id: 'account', label: '挂账' },
] as const;

export type MidTab = 'lines' | 'trail' | 'hist';
export const TRAIL_LABELS: Record<string, string> = {
  checkin: '开牌',
  swap: '换牌',
  join: '加入同行',
  leave: '退出同行',
  post: '加单',
  void: '退项',
  close: '结账',
  ticket: '票种',
  reopen: '反结账',
  incident: '异常',
  discount: '打折',
  deposit: '押金',
  guest: '客人',
};
export type Mate = { visitId: number; tagCode: string; label: string; amountCents: number; lineCount: number; merged?: boolean };
/** 消费明细里门票那一行的「行号」（门票不是明细，没有真的行号；照 demo 能用 ↑↓ 选中） */
export const TICKET_LINE = -1;
/** 在门票那一行上按打折、赠送、改价、退项时的提示（照 demo） */
export const TICKET_GUARD = '门票按票种和在店时长算，不能直接打折、赠送、改价或退';
/** 就地问一句（照 demo）：在命令栏上面出一块，选一项或敲一句，回车确定，Esc 取消 */
type AskOpt = { label: string; sub?: string; value: string };
export type Ask = { title: string; prompt: string; options?: AskOpt[]; placeholder?: string; /** 什么都没敲就回车时用的值 */ fallback?: string; resolve: (v: string | null) => void };
export type StagedCoupon = { platform: CouponPlatform; code: string; dealName: string; amount: number };
/** 整单减免：先记在这一单上，收款时变成一笔「优惠 / 免单」（要授权） */
export type StagedReduce = { key: string; amount: number; reason: string };
/** 收款时等扫码或等 POS 的那一步 */
export type PayStep = { kind: 'scan' | 'pos'; label: string; amount: number };

/** 次卡这次抵多少：权益里选的每张卡各抵几次，按柚子同一个算法分好；一张都没选上是 null */
export function countCardOf(p: CheckoutPreview | undefined, activeUses: Record<number, number>) {
  const picked = (p?.countCards ?? []).filter((c) => c.coverable > 0 && (activeUses[c.cardId] ?? 0) > 0);
  if (!picked.length) return null;
  const alloc = allocateCountCards(
    picked.map((c) => ({ cardId: c.cardId, itemIds: c.itemIds, ticketTypeIds: c.ticketTypeIds, uses: activeUses[c.cardId]! })),
    p?.countCardLines ?? [],
  );
  const short = alloc.find((a) => a.units.length < (activeUses[a.cardId] ?? 0));
  return {
    amount: alloc.reduce((sum, a) => sum + a.amount, 0),
    payments: alloc.map((a) => ({ method: 'count_card' as const, cardId: a.cardId, uses: activeUses[a.cardId]!, amount: a.amount })),
    problem: short ? `${picked.find((c) => c.cardId === short.cardId)?.name ?? '次卡'}这次只能抵 ${short.units.length} 次（别的卡已经抵了同样的项目）` : null,
    names: picked.map((c) => `${c.name} × ${activeUses[c.cardId]}`).join('、'),
  };
}
export type CountCardPick = ReturnType<typeof countCardOf>;

/** 命令栏直接加项目：只有不用选技师、只有一个价格档的项目能直接加；别的进补单台 */
export const itemDirect = (i: ServiceItem) => !i.technicianRequired && i.prices.length <= 1;

/** 收款行在小票和结账区里怎么叫：押金抵扣的那一笔写「押金抵扣」，港元写「港元」 */
export const rowLabel = (r: { method: CheckoutMethod; hkd: boolean; ref: string }) =>
  /^押金 .*抵扣$/.test(r.ref) ? `押金抵扣（${CHECKOUT_METHOD_LABELS[r.method]}）` : r.method === 'cash' && r.hkd ? '港元' : CHECKOUT_METHOD_LABELS[r.method];

/** 一张在店手牌有哪些风险（照 demo 合成一处）：在店太久、临时外出、锁牌外出、有异常待办、挂账多 */
export const riskOf = (t: BoardTag, now: number): string[] => {
  const x = t.visit;
  if (!x) return [];
  const over = overstayOf(stayMinutes(x.checkedInAt, now));
  return [
    ...(over ? [over.label] : []),
    ...(x.awayLockUntil ? ['锁牌外出'] : x.awaySince ? ['外出中'] : []),
    ...(x.openTodos > 0 ? [`异常待办 ${x.openTodos}`] : []),
    ...(x.amountCents >= RISK_AMOUNT_CENTS ? ['挂账多'] : []),
  ];
};

/** 速查：敲的牌号不在店里时，这张牌现在怎样（空着、锁着、今天结过哪几单） */
export function lookupInfoOf(lookup: string | null, tags: BoardTag[], histRows: CheckoutSummary[]) {
  const t = lookup ? tags.find((y) => y.code === lookup) : undefined;
  const blocked = t ? tagBlockedText(t) : null;
  return {
    status: !t ? '库里没有这张牌' : t.visit ? '在店' : t.locked ? '锁着' : t.serviceStatus !== 'normal' ? TAG_SERVICE_LABELS[t.serviceStatus] : !t.active ? '停用' : '空着，可以发',
    facts: t
      ? ([
          ['哪个区', ZONE_LABELS[t.zone].title],
          ['柜型', t.kind === 'vip' ? `VIP 柜（${t.vipLevel ?? ''} 级）` : '普通柜'],
          ['现在能不能发', blocked ?? (t.visit ? '在店里用着' : '能发')],
          ['今天结过几单', `${histRows.filter((h) => lookup !== null && h.tagCodes.includes(lookup)).length} 单`],
        ] as [string, string][])
      : [],
    bills: histRows.filter((h) => lookup !== null && h.tagCodes.includes(lookup)),
  };
}
export type LookupInfo = ReturnType<typeof lookupInfoOf>;
