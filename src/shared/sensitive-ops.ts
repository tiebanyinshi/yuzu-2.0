// 每日敏感操作汇总（8.3.33，店主 2026-12-03《发卡台与收银台优化 PRD》I16「敏感操作日报」；docs/CASHIER_V8326.md 第 19 节）。前后端共用：
//   · 从日结的「异常与提醒」里挑出收银台少收、更正一类的几种，按类别数笔数、合计金额（撤销、恢复原价那一行金额记负，净额相抵）；
//   · 日结页的「敏感操作汇总」、`GET /api/reports/sensitive-ops`、每天推企业微信都用这一份，口径与日结一致。
//   · CX70（店主 2026-12-07）加团购、手工登记的电子支付、押金 / 预付退款、挂账、补录、自动抹零、结账前才挂会员并用储值、只记账不派钟、
//     外出满 24 小时、外出没收预付、收款中原路退回、线下已退；CX71 每类能展开完整清单，另按经办人（收银员）分一节（docs/CASHIER_REVAMP.md 第 5 节）。

import { MANUAL_CONSUME_SELF_LIMIT_CENTS } from './deduction';
import { formatYuan } from './money';
import type { SettlementAnomaly } from './types';

/** 算敏感操作的几种（按这个顺序列）；金额的意思见 SENSITIVE_OP_LABELS 后面的说明 */
export const SENSITIVE_OP_KINDS = [
  'ticket_downgrade',
  'ticket_discount',
  'line_discount',
  'discount',
  'company_charge',
  'checkout_void',
  'line_void',
  'ticket_override',
  'visit_cancel',
  'bill_unlock',
  'refund',
  // CX70：收银台日常但要人过目的几类
  'group_buy',
  'manual_epay',
  'deposit_refund',
  'ar_charge',
  'backfill',
  'round_off',
  'wallet_bind',
  'no_dispatch',
  'away_overdue',
  'away_no_prepay',
  'pay_refund_back',
  'pay_refund_offline',
  // CX54：没入账的扫码钱经授权挪到别的手牌
  'pay_tx_reuse',
  // CX75：新建的协议单位
  'ar_unit_new',
  // 收银台改版 ⑦：经理授权按手机号挂会员（CX62）、撤下会员（CX66）、取消消费密码（CX65）
  'member_phone_attach',
  'member_detach',
  'member_pin_cancel',
  // 亮会员码结账 LM13：客人没带手机也没带卡，值班经理授权用储值付款
  'wallet_pay_grant',
  // CX23：团队负责人先离场的预授权（登记、做单、撤销）
  'preauth',
  // CX37：取消超时提醒（PENDING_DECISIONS「开发时补的默认值」：默认列进日报，待确认）
  'overtime_dismiss',
  // 客人待处理点了「已处理」（店主 2026-12-27，GP7）
  'guest_handled',
  // 房间第 3 批 3d-1：撤销计费（FJ41）、房费换付费人（FJ32，照「扫码收款挪到别的手牌」也列进来，待确认 FJ53）
  'room_fee_revoke',
  'room_fee_payer',
  // 手填金额拆成几笔扣储值（店主 2027-01-02，JD10）
  'manual_consume_split',
] as const satisfies readonly SettlementAnomaly['kind'][];
export type SensitiveOpKind = (typeof SENSITIVE_OP_KINDS)[number];

/**
 * 类别名；金额：降档、打折、优惠是少收的，反结账是那张结账单的金额，退项是作废的明细金额，退款单是退出去的；
 * CX70 的几类：团购是券抵的、手工电子支付与挂账是记的那一笔、押金退款与原路退回 / 线下已退是退出去的、补录是那一步的金额、
 * 抹零是抹掉的、挂会员是储值付的、只记账不派钟是那一行的金额；作废了的那一笔不算金额（写「已作废」）；
 * 预授权（CX23）是登记的金额，做单、撤销那一行不算金额（写做了多少、为什么撤）；
 * 撤销计费是作废的房费，房费换付费人是转到新牌的房费（原牌已经结账、没转的不算）；
 * 手填扣储值是同一位店员这一天给同一位会员扣的合计（一位店员一位会员一行）
 */
export const SENSITIVE_OP_LABELS: Record<SensitiveOpKind, string> = {
  ticket_downgrade: '门票降档',
  ticket_discount: '门票打折 / 赠送 / 改价',
  line_discount: '单项打折 / 赠送',
  discount: '整单打折 / 减免 / 免单',
  company_charge: '公司承担',
  checkout_void: '反结账',
  line_void: '退项（作废明细）',
  ticket_override: '改票种 / 免票',
  visit_cancel: '撤销误开的牌',
  bill_unlock: '解开结账锁单',
  refund: '退款单',
  group_buy: '团购券',
  manual_epay: '手工登记的电子支付',
  deposit_refund: '押金 / 预付退款',
  ar_charge: '挂账',
  backfill: '补录纸质单',
  round_off: '自动抹零',
  wallet_bind: '结账前才挂会员并用储值',
  no_dispatch: '只记账不派钟',
  away_overdue: '外出满 24 小时',
  away_no_prepay: '外出没收预付',
  pay_refund_back: '收款中原路退回',
  pay_refund_offline: '线下已退',
  pay_tx_reuse: '扫码收款挪到别的手牌',
  ar_unit_new: '新建协议单位',
  member_phone_attach: '经理授权按手机号挂会员',
  member_detach: '撤下会员',
  member_pin_cancel: '取消消费密码',
  wallet_pay_grant: '经理授权储值付款',
  preauth: '预授权',
  overtime_dismiss: '取消超时提醒',
  guest_handled: '客人待处理：已处理',
  room_fee_revoke: '撤销计费（房费）',
  room_fee_payer: '房费换付费人',
  manual_consume_split: `手填金额扣储值，一天合计超过 ¥${MANUAL_CONSUME_SELF_LIMIT_CENTS / 100}`,
};

export interface SensitiveOpItem {
  at: string | null;
  docNo: string | null;
  /** 撤销、恢复原价的一行为负数；没有金额的（解开锁单、撤销误开的牌）为 null */
  amount: number | null;
  description: string;
  /** 经办人；没记的（旧的日结快照）为 null */
  staffName: string | null;
  /** 经办人编号（#332）；没记的为 null */
  staffId: number | null;
  /** 会员编号：给了的能点到会员页 */
  memberId?: number;
}

/** CX71 按经办人（收银员）分：这个人这一天各类几笔 */
export interface SensitiveOpStaff {
  /** 经办人；没记的写「没记经办人」；同名的几个人名字后面带编号，分得开 */
  name: string;
  /** 经办人编号；没记编号的（之前的数据）为 null，按名字分 */
  staffId: number | null;
  count: number;
  kinds: { kind: SensitiveOpKind; label: string; count: number }[];
}

export interface SensitiveOpGroup {
  kind: SensitiveOpKind;
  label: string;
  /** 几行（撤销、恢复原价也算一行） */
  count: number;
  /** 金额合计（分，净额） */
  amount: number;
  items: SensitiveOpItem[];
}

export interface SensitiveOpsReport {
  date: string;
  /** 只列有的类别，按 SENSITIVE_OP_KINDS 的顺序 */
  groups: SensitiveOpGroup[];
  count: number;
  /** CX71：按经办人分，笔数多的在前 */
  byStaff: SensitiveOpStaff[];
}

export const SENSITIVE_NO_STAFF = '没记经办人';

const isSensitive = (k: SettlementAnomaly['kind']): k is SensitiveOpKind => (SENSITIVE_OP_KINDS as readonly string[]).includes(k);

/** 从日结的异常里汇总这个营业日的敏感操作 */
export function sensitiveOpsOf(date: string, anomalies: readonly SettlementAnomaly[]): SensitiveOpsReport {
  const groups = new Map<SensitiveOpKind, SensitiveOpGroup>();
  for (const a of anomalies) {
    if (!isSensitive(a.kind)) continue;
    const g = groups.get(a.kind) ?? { kind: a.kind, label: SENSITIVE_OP_LABELS[a.kind], count: 0, amount: 0, items: [] };
    g.count += 1;
    g.amount += a.amount ?? 0;
    g.items.push({
      at: a.at,
      docNo: a.docNo,
      amount: a.amount,
      description: a.description,
      staffName: a.staffName ?? null,
      staffId: a.staffId ?? null,
      ...(a.memberId ? { memberId: a.memberId } : {}),
    });
    groups.set(a.kind, g);
  }
  const list = SENSITIVE_OP_KINDS.flatMap((k) => (groups.has(k) ? [groups.get(k)!] : []));
  return { date, groups: list, count: list.reduce((n, g) => n + g.count, 0), byStaff: byStaffOf(list) };
}

/**
 * 按经办人分：记了编号的按编号分（同名的两个人不并成一个，#332 cashier-daily-distinct-same-name-operators-combined），
 * 没记编号的（之前的数据）按名字分；分出来同名的几个人名字后面带编号
 */
function byStaffOf(groups: readonly SensitiveOpGroup[]): SensitiveOpStaff[] {
  const people = new Map<string, { name: string; staffId: number | null; kinds: Map<SensitiveOpKind, number> }>();
  for (const g of groups)
    for (const i of g.items) {
      const name = i.staffName || SENSITIVE_NO_STAFF;
      const key = i.staffId != null ? `#${i.staffId}` : `@${name}`;
      const p = people.get(key) ?? { name, staffId: i.staffId ?? null, kinds: new Map<SensitiveOpKind, number>() };
      p.kinds.set(g.kind, (p.kinds.get(g.kind) ?? 0) + 1);
      people.set(key, p);
    }
  const sameName = new Map<string, number>();
  for (const p of people.values()) sameName.set(p.name, (sameName.get(p.name) ?? 0) + 1);
  return [...people.values()]
    .map(({ name, staffId, kinds }) => {
      const list = SENSITIVE_OP_KINDS.flatMap((k) => (kinds.has(k) ? [{ kind: k, label: SENSITIVE_OP_LABELS[k], count: kinds.get(k)! }] : []));
      const label = sameName.get(name)! > 1 && staffId !== null ? `${name}（编号 ${staffId}）` : name;
      return { name: label, staffId, count: list.reduce((n, k) => n + k.count, 0), kinds: list };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN') || (a.staffId ?? 0) - (b.staffId ?? 0));
}

/** 不记金额的几种（改票种 / 免票、撤销误开的牌、解开锁单、外出满 24 小时、外出没收预付、取消超时提醒、客人待处理的「已处理」……）：只数笔数 */
export const SENSITIVE_NO_AMOUNT: ReadonlySet<SensitiveOpKind> = new Set([
  'ticket_override',
  'visit_cancel',
  'bill_unlock',
  'away_overdue',
  'away_no_prepay',
  'ar_unit_new',
  'member_phone_attach',
  'member_detach',
  'member_pin_cancel',
  'overtime_dismiss',
  'guest_handled',
]);

/** 一类一句（企业微信、日结页的小结共用）：「门票降档 3 笔，金额 ¥120.00」 */
export const sensitiveGroupText = (g: Pick<SensitiveOpGroup, 'label' | 'count' | 'amount' | 'kind'>) =>
  `${g.label} ${g.count} 笔${SENSITIVE_NO_AMOUNT.has(g.kind) ? '' : `，金额 ${formatYuan(g.amount)}`}`;
