import type { FrontdeskPendingOp } from './pending';

/**
 * 页顶提醒、就地处理里怎么称呼一笔操作：有手牌的写「A8061 的挂账」；没有手牌的（退款、反结账和它们的申请）写这一笔的摘要「退款申请 · 结账单 …」。
 * 试营业前排查，2026-12-31：原来没有手牌的查回来写「已查回： 的收银申请已生效」，看不出是哪一笔
 */
export const pendingName = (op: Pick<FrontdeskPendingOp, 'tagCodes' | 'summary'>, label: string): string =>
  op.tagCodes.length ? `${op.tagCodes.join('、')} 的${label}` : `「${op.summary || label}」`;

/** 手牌 · 摘要；没有手牌的只写摘要，不留一个空的「 · 」在前面 */
export const tagsAnd = (tagCodes: readonly string[], text: string): string => [tagCodes.join('、'), text].filter(Boolean).join(' · ');
