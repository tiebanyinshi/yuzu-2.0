// 每日敏感操作汇总（8.3.33，店主 2026-12-03《发卡台与收银台优化 PRD》I16「敏感操作日报」；docs/CASHIER_V8326.md 第 19 节）。前后端共用：
//   · 从日结的「异常与提醒」里挑出收银台少收、更正一类的几种，按类别数笔数、合计金额（撤销、恢复原价那一行金额记负，净额相抵）；
//   · 日结页的「敏感操作汇总」、`GET /api/reports/sensitive-ops`、每天推企业微信都用这一份，口径与日结一致。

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
] as const satisfies readonly SettlementAnomaly['kind'][];
export type SensitiveOpKind = (typeof SENSITIVE_OP_KINDS)[number];

/** 类别名；金额：降档、打折、优惠是少收的，反结账是那张结账单的金额，退项是作废的明细金额，退款单是退出去的 */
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
};

export interface SensitiveOpItem {
  at: string | null;
  docNo: string | null;
  /** 撤销、恢复原价的一行为负数；没有金额的（解开锁单、撤销误开的牌）为 null */
  amount: number | null;
  description: string;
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
}

const isSensitive = (k: SettlementAnomaly['kind']): k is SensitiveOpKind => (SENSITIVE_OP_KINDS as readonly string[]).includes(k);

/** 从日结的异常里汇总这个营业日的敏感操作 */
export function sensitiveOpsOf(date: string, anomalies: readonly SettlementAnomaly[]): SensitiveOpsReport {
  const groups = new Map<SensitiveOpKind, SensitiveOpGroup>();
  for (const a of anomalies) {
    if (!isSensitive(a.kind)) continue;
    const g = groups.get(a.kind) ?? { kind: a.kind, label: SENSITIVE_OP_LABELS[a.kind], count: 0, amount: 0, items: [] };
    g.count += 1;
    g.amount += a.amount ?? 0;
    g.items.push({ at: a.at, docNo: a.docNo, amount: a.amount, description: a.description });
    groups.set(a.kind, g);
  }
  const list = SENSITIVE_OP_KINDS.flatMap((k) => (groups.has(k) ? [groups.get(k)!] : []));
  return { date, groups: list, count: list.reduce((n, g) => n + g.count, 0) };
}

/** 不记金额的几种（改票种 / 免票、撤销误开的牌、解开锁单）：只数笔数 */
export const SENSITIVE_NO_AMOUNT: ReadonlySet<SensitiveOpKind> = new Set(['ticket_override', 'visit_cancel', 'bill_unlock']);

/** 一类一句（企业微信、日结页的小结共用）：「门票降档 3 笔，金额 ¥120.00」 */
export const sensitiveGroupText = (g: Pick<SensitiveOpGroup, 'label' | 'count' | 'amount' | 'kind'>) =>
  `${g.label} ${g.count} 笔${SENSITIVE_NO_AMOUNT.has(g.kind) ? '' : `，金额 ${formatYuan(g.amount)}`}`;
