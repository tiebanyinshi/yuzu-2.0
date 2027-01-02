// 日报加的几类（CX70，店主 2026-12-07；docs/CASHIER_REVAMP.md 第 5 节）：收银台天天会有、但要人过目的操作，
// 和日结「异常与提醒」里原来那几类一样，按营业日一笔一行列出来，带上经办人（CX71 按收银员分一节）。
//   · 只读、不锁行，在日结的只读快照里跟着 computeSettlement 一起算；都按当前门店。
//   · 作废了的（团购券作废、挂账作废、自动抹零在反结账时撤下、结账单反结账了的手工电子支付与储值……）照样列出、写「已作废」，金额记空（不算进合计）；
//     反结账在「反结账」那一类按整单金额记了，这里再记一遍就重复（#332 cashier-daily-voided-checkout-amount）。
//   · 原路退款没退成的（退款失败、后来改线下已退）在「收款中原路退回」只列不记金额，钱记在「线下已退」那一行（#332 cashier-daily-failed-refund-double-count）。
//   · 每一行带经办人编号（staffId）：按经办人分按编号分，同名的两个人不并成一个（#332 cashier-daily-distinct-same-name-operators-combined）。
//   · 新建协议单位是 CX75（③b）；没入账的钱挪作他用是 CX54（④b）；
//     撤下会员、经理授权按手机号挂会员（与会员管理页取消消费密码）是 ⑦（docs/CASHIER_REVAMP.md 第 13 节）；
//     预授权是 CX23（⑥，团队负责人先离场）：登记、做单、撤销各一行，登记那一行记金额。
//   · ⑤b 加「取消超时提醒」（CX37，值班经理取消一张浴票的提醒，写了原因）：默认列进日报，待确认（PENDING_DECISIONS「开发时补的默认值」）。
//   · 店主 2026-12-27 加「客人待处理：已处理」（GP7，docs/GUEST_PENDING.md）：一位客人处理一次一行，一起消掉的超时提醒不另列。
//   · 店主 2027-01-02 加「手填扣储值超限」（JD10）：一位店员一位会员一天一行，只提醒、扣款照旧不拦。

import { COUPON_PLATFORM_LABELS, type CouponPlatform } from '@shared/checkout';
import { PAYMENT_METHOD_LABELS, type PaymentMethod } from '@shared/labels';
import { BATH_TICKET_HOURS } from '@shared/frontdesk-risk';
import { MANUAL_CONSUME_SELF_LIMIT_CENTS } from '@shared/deduction';
import { formatYuan } from '@shared/money';
import { can, type Duty, type Role } from '@shared/permissions';
import type { SettlementAnomaly } from '@shared/types';
import type { Db } from '../db';
import { subjectOf } from '../auth/role-permissions';
import { clockIn, storeTimeZone } from '../lib/dates';
import { currentStoreId } from '../lib/store-context';

/**
 * 手工登记的电子支付每天的导出（收银台改版 CX73）：这一天结账时手工记的微信、支付宝、银行卡，一笔一行，和 POS、商户后台对账。
 * 反结账了的照样列出（状态写「已反结账」）
 */
export async function manualEpayExport(db: Db, date: string, timezone: string): Promise<(string | number)[][]> {
  const rows = await db<{ at: string; checkoutNo: string; method: PaymentMethod; amount: number; ref: string; staffName: string; status: string }[]>`
    SELECT to_char(c.created_at AT TIME ZONE ${timezone}, 'YYYY-MM-DD HH24:MI:SS') AS at, c.checkout_no, p.method, p.amount, p.ref, s.display_name AS staff_name, c.status
    FROM checkout_payments p JOIN checkouts c ON c.id = p.checkout_id JOIN staff s ON s.id = c.operator_id
    WHERE p.method IN ('wechat', 'alipay', 'bank_card') AND p.pay_tx_id IS NULL AND c.business_date = ${date} AND c.store_id = ${sid()}
    ORDER BY c.created_at, p.id`;
  const y = (c: number) => (c / 100).toFixed(2);
  return [
    ['营业日', '时间', '结账单号', '方式', '金额（元）', '参考号 / 单号', '收银员', '状态'],
    ...rows.map((r) => [date, r.at, r.checkoutNo, PAYMENT_METHOD_LABELS[r.method], y(Number(r.amount)), r.ref || '没写单号', r.staffName, r.status === 'voided' ? '已反结账' : '有效']),
  ];
}

/** 外出满多久进日报（CX70「外出满 24 小时」） */
export const AWAY_OVERDUE_HOURS = 24;

const sid = () => currentStoreId();
const tail = (code: string) => (code.length > 4 ? `尾号 ${code.slice(-4)}` : code);
const voidedNote = (voided: boolean) => (voided ? '（已作废）' : '');
/** 经办人编号（LEFT JOIN 没对上的为空） */
const idOf = (id: number | string | null) => (id === null ? null : Number(id));

/** 这个营业日收银台的 CX70 几类（按类、再按时间排） */
export async function cashierSensitiveAnomalies(db: Db, date: string): Promise<SettlementAnomaly[]> {
  const out: SettlementAnomaly[] = [];

  // 团购券：登记在这一天结账单上的每一张（券码只写尾号）
  const coupons = await db<
    { at: string; checkoutNo: string; platform: CouponPlatform; code: string; dealName: string; amount: number; status: string; staffId: number; staffName: string; checkoutStatus: string }[]
  >`
    SELECT g.registered_at AS at, c.checkout_no, g.platform, g.code, g.deal_name, g.amount, g.status, s.id AS staff_id, s.display_name AS staff_name, c.status AS checkout_status
    FROM group_buy_coupons g JOIN checkouts c ON c.id = g.checkout_id JOIN staff s ON s.id = g.registered_by
    WHERE g.business_date = ${date} AND c.store_id = ${sid()} ORDER BY g.registered_at, g.id`;
  for (const g of coupons) {
    const voided = g.status !== 'active' || g.checkoutStatus === 'voided';
    out.push({
      kind: 'group_buy',
      at: g.at,
      docNo: g.checkoutNo,
      memberName: null,
      amount: voided ? null : Number(g.amount),
      staffId: Number(g.staffId),
      staffName: g.staffName,
      description: `${COUPON_PLATFORM_LABELS[g.platform] ?? g.platform}${g.dealName ? `「${g.dealName}」` : ''} · ${tail(g.code)} · 抵 ${formatYuan(Number(g.amount))} · ${g.staffName}${g.checkoutStatus === 'voided' ? '（结账单已反结账）' : voidedNote(voided)}`,
    });
  }

  // 手工登记的电子支付：结账时记的微信、支付宝、刷卡，不是扫码付自动记的（没挂扫码收款）
  const manual = await db<{ at: string; checkoutNo: string; method: PaymentMethod; amount: number; ref: string; staffId: number; staffName: string; status: string }[]>`
    SELECT c.created_at AS at, c.checkout_no, p.method, p.amount, p.ref, s.id AS staff_id, s.display_name AS staff_name, c.status
    FROM checkout_payments p JOIN checkouts c ON c.id = p.checkout_id JOIN staff s ON s.id = c.operator_id
    WHERE p.method IN ('wechat', 'alipay', 'bank_card') AND p.pay_tx_id IS NULL AND c.business_date = ${date} AND c.store_id = ${sid()}
    ORDER BY c.created_at, p.id`;
  for (const m of manual) {
    out.push({
      kind: 'manual_epay',
      at: m.at,
      docNo: m.checkoutNo,
      memberName: null,
      // 结账单反结账了：照样列出，金额记空（反结账那一类已按整单记了）
      amount: m.status === 'voided' ? null : Number(m.amount),
      staffId: Number(m.staffId),
      staffName: m.staffName,
      description: `手工登记${PAYMENT_METHOD_LABELS[m.method]} ${formatYuan(Number(m.amount))}${m.ref ? `（单号 ${m.ref}）` : '（没写单号）'} · ${m.staffName}${m.status === 'voided' ? '（结账单已反结账）' : ''}`,
    });
  }

  // 押金 / 预付退款：一键退押金、撤销来访时退的（结账时抵扣的不算退款；结账时多出、原路退回的在下面另列）
  const deposits = await db<
    { at: string; depositNo: string; kind: string; method: PaymentMethod; amount: number; refundKind: string; refundRef: string; tagCode: string | null; staffId: number; staffName: string }[]
  >`
    SELECT d.refunded_at AS at, d.deposit_no, d.kind, d.method, d.amount, d.refund_kind, d.refund_ref, t.code AS tag_code, s.id AS staff_id, s.display_name AS staff_name
    FROM tag_deposits d JOIN staff s ON s.id = d.refunded_by LEFT JOIN visits v ON v.id = d.visit_id LEFT JOIN hand_tags t ON t.id = v.tag_id
    WHERE d.refund_business_date = ${date} AND d.refund_kind IN ('manual', 'cancel') AND d.store_id = ${sid()}
    ORDER BY d.refunded_at, d.id`;
  for (const d of deposits) {
    out.push({
      kind: 'deposit_refund',
      at: d.at,
      docNo: d.depositNo,
      memberName: null,
      amount: Number(d.amount),
      staffId: Number(d.staffId),
      staffName: d.staffName,
      description: `${d.kind === 'deposit' ? '退押金' : '退预付'}${d.tagCode ? `（手牌 ${d.tagCode}）` : ''} · ${PAYMENT_METHOD_LABELS[d.method]} ${formatYuan(Number(d.amount))}${d.refundRef ? `（原路退回，退款参考号 ${d.refundRef}）` : ''}${d.refundKind === 'cancel' ? ' · 撤销来访时退' : ''} · ${d.staffName}`,
    });
  }
  // 结账时多出、手工登记的微信 / 支付宝 / 银行卡原路退回的（DL3，#739）：押金上记着参考号，退了多少按押金编号记在那次结账的审计里（depositReturned）。
  // 结账单后来反结账了照样列：钱已经在 POS 机或商户后台退回去了（反结账不把押金改回押着）
  const originReturns = await db<
    {
      at: string;
      depositNo: string;
      kind: string;
      method: PaymentMethod;
      amount: number | null;
      refundRef: string;
      tagCode: string | null;
      checkoutNo: string;
      checkoutStatus: string;
      staffId: number;
      staffName: string;
    }[]
  >`
    SELECT d.refunded_at AS at, d.deposit_no, d.kind, d.method, d.refund_ref, t.code AS tag_code, c.checkout_no, c.status AS checkout_status,
           s.id AS staff_id, s.display_name AS staff_name,
           (SELECT (i->>'amount')::int FROM audit_logs a CROSS JOIN LATERAL jsonb_array_elements(a.detail->'depositReturned'->'items') i
             WHERE a.business_date = d.refund_business_date AND a.action = 'frontdesk_checkout' AND a.target_type = 'checkout' AND a.target_id = c.id::text
               AND i->>'depositNo' = d.deposit_no AND i->>'to' = 'origin'
             LIMIT 1) AS amount
    FROM tag_deposits d JOIN checkouts c ON c.id = d.checkout_id JOIN staff s ON s.id = d.refunded_by
    LEFT JOIN visits v ON v.id = d.visit_id LEFT JOIN hand_tags t ON t.id = v.tag_id
    WHERE d.refund_business_date = ${date} AND d.refund_kind = 'checkout' AND d.refund_ref <> '' AND d.store_id = ${sid()}
    ORDER BY d.refunded_at, d.id`;
  for (const r of originReturns) {
    const amount = r.amount === null ? null : Number(r.amount);
    out.push({
      kind: 'deposit_refund',
      at: r.at,
      docNo: r.depositNo,
      memberName: null,
      amount,
      staffId: Number(r.staffId),
      staffName: r.staffName,
      description: `结账时多出的${r.kind === 'deposit' ? '押金' : '预付'}${r.tagCode ? `（手牌 ${r.tagCode}）` : ''} · ${PAYMENT_METHOD_LABELS[r.method]} ${amount === null ? '金额见结账单' : formatYuan(amount)}（原路退回，退款参考号 ${r.refundRef}；结账单 ${r.checkoutNo}${r.checkoutStatus === 'voided' ? '，已反结账' : ''}） · ${r.staffName}`,
    });
  }

  // 挂账：记到协议单位上的每一笔
  const charges = await db<{ at: string; checkoutNo: string; amount: number; accountName: string; signer: string; note: string; status: string; staffId: number; staffName: string }[]>`
    SELECT ch.created_at AS at, c.checkout_no, ch.amount_cents AS amount, a.name AS account_name, ch.signer, ch.note, ch.status, s.id AS staff_id, s.display_name AS staff_name
    FROM ar_charges ch JOIN checkouts c ON c.id = ch.checkout_id JOIN ar_accounts a ON a.id = ch.account_id JOIN staff s ON s.id = ch.created_by
    WHERE ch.business_date = ${date} AND c.store_id = ${sid()} ORDER BY ch.created_at, ch.id`;
  for (const ch of charges) {
    const voided = ch.status === 'voided';
    out.push({
      kind: 'ar_charge',
      at: ch.at,
      docNo: ch.checkoutNo,
      memberName: null,
      amount: voided ? null : Number(ch.amount),
      staffId: Number(ch.staffId),
      staffName: ch.staffName,
      description: `挂「${ch.accountName}」${formatYuan(Number(ch.amount))}${ch.signer ? ` · 签字 ${ch.signer}` : ''}${ch.note ? `（${ch.note}）` : ''} · ${ch.staffName}${voidedNote(voided)}`,
    });
  }

  // 新建的协议单位（CX75）：这一天建的，收银台结账挂账时建的与 ERP 建的都列；不算金额，写额度
  const units = await db<{ at: string; code: string; name: string; creditLimit: string | null; origin: string | null; staffId: number | null; staffName: string | null }[]>`
    SELECT a.created_at AS at, a.detail->>'code' AS code, a.detail->>'name' AS name, a.detail->>'creditLimitCents' AS credit_limit,
           a.detail->>'from' AS origin, s.id AS staff_id, s.display_name AS staff_name
    FROM audit_logs a LEFT JOIN staff s ON s.id = a.staff_id
    WHERE a.action = 'ar_unit' AND a.detail->>'op' = 'create' AND a.business_date = ${date} AND a.store_id = ${sid()}
    ORDER BY a.created_at, a.id`;
  for (const u of units) {
    const staff = u.staffName ?? '—';
    out.push({
      kind: 'ar_unit_new',
      at: u.at,
      docNo: u.code,
      memberName: null,
      amount: null,
      staffId: idOf(u.staffId),
      staffName: u.staffName,
      description: `新建「${u.name}」· 挂账额度 ${u.creditLimit ? formatYuan(Number(u.creditLimit)) : '不限'} · ${u.origin === 'checkout' ? '收银台结账时建' : 'ERP 建'} · ${staff}`,
    });
  }

  // 自动抹零：结账时系统按规则抹掉的零头（反结账时撤下的写「已作废」）
  const rounds = await db<{ at: string; docNo: string | null; amount: number; status: string; staffId: number; staffName: string }[]>`
    SELECT d.created_at AS at, coalesce(v.visit_no, b.bill_no) AS doc_no, d.list_amount - d.final_amount AS amount, d.status, s.id AS staff_id, s.display_name AS staff_name
    FROM bill_line_discounts d JOIN bills b ON b.id = d.bill_id JOIN staff s ON s.id = d.staff_id LEFT JOIN visits v ON v.bill_id = d.bill_id
    WHERE d.rule = 'round_off' AND d.business_date = ${date} AND b.store_id = ${sid()} ORDER BY d.created_at, d.id`;
  for (const r of rounds) {
    const voided = r.status !== 'active';
    out.push({
      kind: 'round_off',
      at: r.at,
      docNo: r.docNo,
      memberName: null,
      amount: voided ? null : Number(r.amount),
      staffId: Number(r.staffId),
      staffName: r.staffName,
      description: `自动抹零 ${formatYuan(Number(r.amount))} · ${r.staffName}${voided ? '（反结账时已撤下）' : ''}`,
    });
  }

  // 结账前才挂会员并用储值：来访中途补记了会员（不是接待时就记的），同一营业日结账用了这位会员的储值
  const binds = await db<
    { at: string; visitNo: string; tagCode: string; memberName: string; checkoutNo: string; amount: number; staffId: number | null; staffName: string | null; checkoutStatus: string }[]
  >`
    SELECT c.created_at AS at, a.detail->>'visitNo' AS visit_no, a.detail->>'tagCode' AS tag_code, a.detail->>'memberName' AS member_name,
           c.checkout_no, sum(p.amount)::bigint AS amount, s.id AS staff_id, s.display_name AS staff_name, c.status AS checkout_status
    FROM audit_logs a LEFT JOIN staff s ON s.id = a.staff_id
    JOIN checkout_bills cb ON cb.visit_id::text = a.target_id
    JOIN checkouts c ON c.id = cb.checkout_id AND c.business_date = ${date} AND c.created_at > a.created_at
    JOIN checkout_payments p ON p.checkout_id = c.id AND p.method = 'wallet' AND p.member_id::text = a.detail->>'memberId'
    WHERE a.action = 'frontdesk_bind_member' AND a.business_date = ${date} AND a.store_id = ${sid()}
    GROUP BY a.id, c.id, s.id ORDER BY c.created_at, a.id`;
  for (const b of binds) {
    out.push({
      kind: 'wallet_bind',
      at: b.at,
      docNo: b.checkoutNo,
      memberName: b.memberName,
      // 结账单反结账了：储值已按原单撤销，金额记空
      amount: b.checkoutStatus === 'voided' ? null : Number(b.amount),
      staffId: idOf(b.staffId),
      staffName: b.staffName,
      description: `手牌 ${b.tagCode}（${b.visitNo}）中途补记会员「${b.memberName}」，结账用储值付 ${formatYuan(Number(b.amount))} · 补记的人 ${b.staffName ?? ''}${b.checkoutStatus === 'voided' ? '（结账单已反结账）' : ''}`,
    });
  }

  // 只记账不派钟：收银台补单挂上的要技师的项目，勾了「只记账」
  const noDispatch = await db<{ at: string; docNo: string | null; name: string; quantity: number; amount: number; status: string; staffId: number; staffName: string }[]>`
    SELECT l.posted_at AS at, coalesce(v.visit_no, b.bill_no) AS doc_no, l.name, l.quantity, l.amount, l.status, s.id AS staff_id, s.display_name AS staff_name
    FROM bill_lines l JOIN bills b ON b.id = l.bill_id JOIN staff s ON s.id = l.posted_by LEFT JOIN visits v ON v.bill_id = l.bill_id
    WHERE l.no_dispatch AND l.business_date = ${date} AND b.store_id = ${sid()} ORDER BY l.posted_at, l.id`;
  for (const l of noDispatch) {
    const voided = l.status !== 'active';
    out.push({
      kind: 'no_dispatch',
      at: l.at,
      docNo: l.docNo,
      memberName: null,
      amount: voided ? null : Number(l.amount),
      staffId: Number(l.staffId),
      staffName: l.staffName,
      description: `${l.name} × ${l.quantity} 只记账、不派钟 · ${l.staffName}${voidedNote(voided)}`,
    });
  }

  // 锁牌外出：没收预付就锁的（这一天锁的），外出满 24 小时的（满的那一刻落在这一天：前一个营业日锁的，到现在还锁着或锁满了 24 小时才解开）
  const aways = await db<{ at: string; overdue: boolean; visitNo: string; tagCode: string; staffId: number | null; staffName: string | null; releasedAt: string | null; noPrepay: boolean }[]>`
    SELECT CASE WHEN a.business_date = ${date} THEN l.locked_at ELSE l.locked_at + make_interval(hours => ${AWAY_OVERDUE_HOURS}) END AS at,
           a.business_date <> ${date} AS overdue, a.detail->>'visitNo' AS visit_no, a.detail->>'tagCode' AS tag_code,
           s.id AS staff_id, s.display_name AS staff_name, l.released_at, jsonb_typeof(a.detail->'deposit') IS DISTINCT FROM 'object' AS no_prepay
    FROM audit_logs a JOIN visit_tag_locks l ON l.id = (a.detail->>'lockId')::bigint LEFT JOIN staff s ON s.id = a.staff_id
    WHERE a.action = 'tag_away_locked' AND a.store_id = ${sid()}
      AND ((a.business_date = ${date} AND jsonb_typeof(a.detail->'deposit') IS DISTINCT FROM 'object')
           OR (a.business_date = ${date}::date - 1
               AND l.locked_at + make_interval(hours => ${AWAY_OVERDUE_HOURS}) <= now()
               AND (l.released_at IS NULL OR l.released_at >= l.locked_at + make_interval(hours => ${AWAY_OVERDUE_HOURS}))))
    ORDER BY 1, a.id`;
  for (const a of aways) {
    out.push(
      a.overdue
        ? {
            kind: 'away_overdue',
            at: a.at,
            docNo: a.visitNo,
            memberName: null,
            amount: null,
            staffId: idOf(a.staffId),
            staffName: a.staffName,
            description: `手牌 ${a.tagCode} 锁牌外出满 ${AWAY_OVERDUE_HOURS} 小时${a.releasedAt ? '（之后解开了）' : '，还锁着'}${a.noPrepay ? ' · 没收预付' : ''} · 锁牌的人 ${a.staffName ?? ''}`,
          }
        : {
            kind: 'away_no_prepay',
            at: a.at,
            docNo: a.visitNo,
            memberName: null,
            amount: null,
            staffId: idOf(a.staffId),
            staffName: a.staffName,
            description: `手牌 ${a.tagCode} 锁牌外出，没收预付 · ${a.staffName ?? ''}`,
          },
    );
  }

  // 取消超时提醒（CX37）：值班经理取消的那一张浴票、原因（这一天取消的）
  const dismissals = await db<{ at: string; visitNo: string; tagCode: string; hours: number; reason: string; staffId: number; staffName: string }[]>`
    SELECT d.created_at AS at, v.visit_no, t.code AS tag_code, d.hours, d.reason, s.id AS staff_id, s.display_name AS staff_name
    FROM visit_overtime_dismissals d JOIN visits v ON v.id = d.visit_id JOIN hand_tags t ON t.id = v.tag_id JOIN staff s ON s.id = d.created_by
    WHERE d.business_date = ${date} AND d.store_id = ${sid()}
      -- 在「客人待处理」点「已处理」一起消掉的，下面那一类已经列了
      AND NOT EXISTS (SELECT 1 FROM visit_handlings h WHERE h.client_key = d.client_key)
    ORDER BY d.created_at, d.id`;
  for (const d of dismissals) {
    out.push({
      kind: 'overtime_dismiss',
      at: d.at,
      docNo: d.visitNo,
      memberName: null,
      amount: null,
      staffId: Number(d.staffId),
      staffName: d.staffName,
      description: `手牌 ${d.tagCode} 第 ${Number(d.hours) / BATH_TICKET_HOURS + 1} 张浴票（满 ${d.hours} 小时）的超时提醒取消了 · ${d.reason} · ${d.staffName}`,
    });
  }

  // 客人待处理点了「已处理」（店主 2026-12-27，GP7）：当时为什么提醒、怎么处理的；结账自动消掉的不列
  const handled = await db<{ at: string; visitNo: string; tagCode: string; reasons: string[]; note: string; staffId: number; staffName: string }[]>`
    SELECT h.created_at AS at, v.visit_no, t.code AS tag_code, h.reasons, h.note, s.id AS staff_id, s.display_name AS staff_name
    FROM visit_handlings h JOIN visits v ON v.id = h.visit_id JOIN hand_tags t ON t.id = v.tag_id JOIN staff s ON s.id = h.created_by
    WHERE h.business_date = ${date} AND h.store_id = ${sid()} AND NOT h.auto ORDER BY h.created_at, h.id`;
  for (const h of handled) {
    out.push({
      kind: 'guest_handled',
      at: h.at,
      docNo: h.visitNo,
      memberName: null,
      amount: null,
      staffId: Number(h.staffId),
      staffName: h.staffName,
      description: `手牌 ${h.tagCode} ${h.reasons.join('；')} · 已处理：${h.note} · ${h.staffName}`,
    });
  }

  // 扫码收款的退款：收款中没入账就整笔原路退回的；结账多扫自动退回的（CX52）；原路退失败、改成线下已退的
  const payRefunds = await db<
    {
      at: string;
      op: string;
      outTradeNo: string | null;
      amount: number | null;
      reason: string;
      staffId: number | null;
      staffName: string | null;
      method: PaymentMethod | null;
      checkoutNo: string | null;
      fromScope: string | null;
      approverName: string | null;
      backStatus: string | null;
      depositNo: string | null;
    }[]
  >`
    SELECT a.created_at AS at, a.detail->>'op' AS op, a.detail->>'method' AS method, a.detail->>'checkoutNo' AS checkout_no, a.detail->>'from' AS from_scope, a.detail->>'approverName' AS approver_name,
           a.detail->>'depositNo' AS deposit_no,
           coalesce(a.detail->>'outTradeNo', t.out_trade_no) AS out_trade_no,
           coalesce((a.detail->>'amountCents')::bigint, r.amount_cents) AS amount,
           coalesce(a.detail->>'reason', a.detail->>'note', '') AS reason, s.id AS staff_id, s.display_name AS staff_name, back.status AS back_status
    FROM audit_logs a LEFT JOIN staff s ON s.id = a.staff_id
    LEFT JOIN pay_refunds r ON a.target_type = 'pay_refund' AND r.id::text = a.target_id LEFT JOIN pay_transactions t ON t.id = r.tx_id
    -- 原路退回（没入账整笔退、结账多扫退、先付的预付退回付款人）的那一条退款记录现在退成没有：审计里记了 refundId 的按它找；
    -- 之前的按同一笔交易、同一个事务里写的（退款记录与审计的 created_at 都是事务开始的时刻）找
    LEFT JOIN LATERAL (
      SELECT pr.status FROM pay_refunds pr
      WHERE a.detail->>'op' IN ('refund_unconsumed', 'refund_overscan', 'refund_stay_prepay') AND a.target_type = 'pay_transaction' AND pr.refund_id IS NULL
        AND CASE WHEN a.detail ? 'refundId' THEN pr.id = (a.detail->>'refundId')::bigint
                 ELSE pr.tx_id::text = a.target_id AND pr.created_at = a.created_at AND pr.amount_cents = (a.detail->>'amountCents')::bigint END
      ORDER BY pr.id LIMIT 1
    ) back ON true
    WHERE a.action = 'pay_terminal' AND a.business_date = ${date} AND a.store_id = ${sid()} AND a.detail->>'op' IN ('refund_unconsumed', 'offline', 'refund_overscan', 'reuse', 'refund_stay_prepay')
    ORDER BY a.id`;
  for (const p of payRefunds) {
    const offline = p.op === 'offline';
    // 原路没退成（退款失败还没处理，或改成了线下已退）：只列不记金额；改线下已退的，钱记在「线下已退」那一行
    const notBack = !offline && (p.backStatus === 'failed' || p.backStatus === 'offline');
    const notBackNote = notBack ? (p.backStatus === 'offline' ? '（原路没退成，已改线下已退，金额记在「线下已退」）' : '（原路没退成，还没处理）') : '';
    if (p.op === 'reuse') {
      // CX54：没入账的扫码钱经值班经理授权挪到别的手牌（桌）结账
      out.push({
        kind: 'pay_tx_reuse',
        at: p.at,
        docNo: p.outTradeNo,
        memberName: null,
        amount: p.amount === null ? null : Number(p.amount),
        staffId: idOf(p.staffId),
        staffName: p.staffName,
        description: `${p.fromScope ?? ''}的扫码钱挪去结账单 ${p.checkoutNo ?? ''}${p.amount === null ? '' : ` ${formatYuan(Number(p.amount))}`} · ${p.reason} · 授权 ${p.approverName ?? ''} · ${p.staffName ?? ''}`,
      });
      continue;
    }
    out.push({
      kind: offline ? 'pay_refund_offline' : 'pay_refund_back',
      at: p.at,
      docNo: p.outTradeNo,
      memberName: null,
      amount: p.amount === null || notBack ? null : Number(p.amount),
      staffId: idOf(p.staffId),
      staffName: p.staffName,
      // CX56：线下已退写实际怎么退的（8.4 以前的没有）
      description:
        p.op === 'refund_stay_prepay'
          ? // CX13：扫码替别的手牌先付的预付，多出来的或单独退的，原路退回付款人
            `扫码先付的预付 ${p.depositNo ?? ''}${p.amount === null ? '' : ` ${formatYuan(Number(p.amount))}`} 原路退回付款人 · ${p.reason} · ${p.staffName ?? ''}${notBackNote}`
          : p.op === 'refund_overscan'
            ? // CX52：结账时多扫的部分，结账后自动原路退回
              `结账多扫${p.amount === null ? '' : ` ${formatYuan(Number(p.amount))}`}，自动原路退回（结账单 ${p.checkoutNo ?? ''}） · ${p.staffName ?? ''}${notBackNote}`
            : `${offline ? `原路退款没退成，改成线下已退${p.method ? `（${PAYMENT_METHOD_LABELS[p.method] ?? p.method}退）` : ''}` : '扫码收款没入账，整笔原路退回'}${p.amount === null ? '' : ` ${formatYuan(Number(p.amount))}`} · ${p.reason} · ${p.staffName ?? ''}${notBackNote}`,
    });
  }

  // 收银台改版 ⑦（docs/CASHIER_REVAMP.md 第 13 节）：经理授权按手机号挂会员（CX62）、撤下会员（CX66）、会员管理页取消消费密码（CX65）
  const memberOps = await db<
    {
      at: string;
      action: string;
      visitNo: string | null;
      tagCode: string | null;
      memberName: string | null;
      memberNo: string | null;
      reason: string;
      approverName: string | null;
      phoneLast4: string | null;
      attachedByName: string | null;
      staffId: number | null;
      staffName: string | null;
    }[]
  >`
    SELECT a.created_at AS at, a.action, a.detail->>'visitNo' AS visit_no, a.detail->>'tagCode' AS tag_code, a.detail->>'memberName' AS member_name,
           a.detail->>'memberNo' AS member_no, coalesce(a.detail->>'reason', '') AS reason, a.detail->>'approverName' AS approver_name,
           a.detail->>'phoneLast4' AS phone_last4, a.detail->>'attachedByName' AS attached_by_name, s.id AS staff_id, s.display_name AS staff_name
    FROM audit_logs a LEFT JOIN staff s ON s.id = a.staff_id
    WHERE a.business_date = ${date} AND a.store_id = ${sid()}
      AND (a.action IN ('frontdesk_detach_member', 'member_pay_pin_cancel') OR (a.action = 'frontdesk_bind_member' AND a.detail->>'via' = 'phone_grant'))
    ORDER BY a.id`;
  for (const m of memberOps) {
    const staff = m.staffName ?? '';
    if (m.action === 'frontdesk_bind_member') {
      out.push({
        kind: 'member_phone_attach',
        at: m.at,
        docNo: m.visitNo,
        memberName: m.memberName,
        amount: null,
        staffId: idOf(m.staffId),
        staffName: m.staffName,
        description: `手牌 ${m.tagCode ?? ''} 按手机号挂会员「${m.memberName ?? ''}」（核对手机后 4 位 ${m.phoneLast4 ?? ''}） · 授权 ${m.approverName ?? ''} · ${staff}`,
      });
    } else if (m.action === 'frontdesk_detach_member') {
      out.push({
        kind: 'member_detach',
        at: m.at,
        docNo: m.visitNo,
        memberName: m.memberName,
        amount: null,
        staffId: idOf(m.staffId),
        staffName: m.staffName,
        description: `手牌 ${m.tagCode ?? ''} 撤下会员「${m.memberName ?? ''}」 · ${m.reason} · 挂的人 ${m.attachedByName ?? ''}${m.approverName ? ` · 授权 ${m.approverName}` : ''} · ${staff}`,
      });
    } else {
      out.push({
        kind: 'member_pin_cancel',
        at: m.at,
        docNo: m.memberNo,
        memberName: m.memberName,
        amount: null,
        staffId: idOf(m.staffId),
        staffName: m.staffName,
        description: `会员「${m.memberName ?? ''}」的消费密码取消了（储值付款不用密码，直到重新设） · ${m.reason} · ${staff}`,
      });
    }
  }

  // 亮会员码结账 LM13（docs/CASHIER_REVAMP.md 第 22 节）：客人没带手机也没带会员卡，值班经理核对手机后 4 位授权以后扣的储值——一笔扣款一条
  const walletGrants = await db<
    { at: string; memberName: string | null; amount: string | null; opText: string | null; approverName: string | null; staffId: number | null; staffName: string | null }[]
  >`
    SELECT a.created_at AS at, a.detail->>'memberName' AS member_name, a.detail->>'amount' AS amount, a.detail->>'opText' AS op_text,
           a.detail->>'approverName' AS approver_name, s.id AS staff_id, s.display_name AS staff_name
    FROM audit_logs a LEFT JOIN staff s ON s.id = a.staff_id
    WHERE a.business_date = ${date} AND a.store_id = ${sid()} AND a.action = 'wallet_pay_grant'
    ORDER BY a.id`;
  for (const g of walletGrants) {
    out.push({
      kind: 'wallet_pay_grant',
      at: g.at,
      docNo: null,
      memberName: g.memberName,
      amount: g.amount === null ? null : Number(g.amount),
      staffId: idOf(g.staffId),
      staffName: g.staffName,
      description: `会员「${g.memberName ?? ''}」没带手机也没带会员卡，经理授权用储值付款（${g.opText ?? ''}） · 授权 ${g.approverName ?? ''} · ${g.staffName ?? ''}`,
    });
  }

  // 预授权（CX23）：团队负责人先离场时登记的银行卡预授权——这一天登记的、做单的、撤销的各一行（登记那一行记金额，做单、撤销的不重复算）
  const preauths = await db<
    {
      at: string;
      ev: 'register' | 'complete' | 'void';
      preauthNo: string;
      teamName: string;
      bookingNo: string;
      amount: number;
      posRef: string;
      validHours: number;
      guarantor: string;
      completedRef: string | null;
      completedAmount: number | null;
      voidReason: string | null;
      staffId: number;
      staffName: string;
    }[]
  >`
    SELECT x.at, x.ev, p.preauth_no, b.team_name, b.booking_no, p.amount_cents AS amount, p.pos_ref, p.guarantor,
           round(extract(epoch FROM p.expires_at - p.registered_at) / 3600)::int AS valid_hours,
           p.completed_ref, p.completed_amount_cents AS completed_amount, p.void_reason, s.id AS staff_id, s.display_name AS staff_name
    FROM team_preauths p JOIN group_bookings b ON b.id = p.group_booking_id
    CROSS JOIN LATERAL (VALUES ('register', p.registered_at, p.registered_by, p.business_date),
                               ('complete', p.completed_at, p.completed_by, p.completed_business_date),
                               ('void', p.voided_at, p.voided_by, p.voided_business_date)) AS x(ev, at, staff_id, day)
    JOIN staff s ON s.id = x.staff_id
    WHERE x.day = ${date} AND p.store_id = ${sid()}
    ORDER BY x.at, p.id`;
  for (const p of preauths) {
    const head = `团队「${p.teamName}」（${p.bookingNo}）预授权 ${formatYuan(Number(p.amount))}`;
    out.push({
      kind: 'preauth',
      at: p.at,
      docNo: p.preauthNo,
      memberName: null,
      amount: p.ev === 'register' ? Number(p.amount) : null,
      staffId: Number(p.staffId),
      staffName: p.staffName,
      description:
        p.ev === 'register'
          ? `${head} 登记 · POS 参考号 ${p.posRef} · 有效期 ${p.validHours} 小时 · 担保人 ${p.guarantor} · ${p.staffName}`
          : p.ev === 'complete'
            ? `${head} 做单 ${formatYuan(Number(p.completedAmount ?? 0))} · 完成参考号 ${p.completedRef ?? ''} · ${p.staffName}`
            : `${head} 撤销 · ${p.voidReason ?? ''} · ${p.staffName}`,
    });
  }
  out.push(...(await manualConsumeSplits(db, date)));
  return out;
}

/** 说明里最多列几张单号 */
const SPLIT_DOCS = 6;

/**
 * 手填金额拆成几笔扣储值（店主 2027-01-02，JD10）：单笔手填超过上限要当场授权（MANUAL_CONSUME_SELF_LIMIT_CENTS），拆成几笔就不用。
 * 扣款不拦，只在这里列出来给店主、店总看：同一位店员、同一位会员、同一个营业日，没授权过的手填金额合计超过上限的一行。
 *   · 只算会员工作台直接扣的手填那几行；从项目里选的、当场授权过的、已撤销的不算；结账与手牌预付用储值的有自己的账单，不算；
 *   · 单笔本来就不用授权的人（能撤销会员消费的：值班经理及以上）不列，按他现在的岗位看。
 */
async function manualConsumeSplits(db: Db, date: string): Promise<SettlementAnomaly[]> {
  const rows = await db<
    {
      staffId: number;
      staffName: string;
      role: Role;
      duties: Duty[] | null;
      position: unknown;
      permissionAdjust: unknown;
      memberId: number;
      memberName: string;
      memberNo: string;
      count: number;
      amount: number;
      firstAt: string;
      lastAt: string;
      docNos: string[];
    }[]
  >`
    SELECT s.id AS staff_id, s.display_name AS staff_name, s.role, s.duties, s.position, s.permission_adjust, m.id AS member_id, m.name AS member_name, m.member_no,
           count(*)::int AS count, sum(x.manual)::bigint AS amount, min(c.created_at) AS first_at, max(c.created_at) AS last_at, array_agg(c.doc_no ORDER BY c.created_at, c.id) AS doc_nos
    FROM consumptions c
    CROSS JOIN LATERAL (SELECT sum(l.amount) AS manual FROM consumption_lines l WHERE l.consumption_id = c.id AND l.item_id IS NULL) x
    JOIN staff s ON s.id = c.operator_id JOIN members m ON m.id = c.member_id
    WHERE c.business_date = ${date} AND c.store_id = ${sid()} AND c.status = 'completed' AND c.checkout_id IS NULL AND c.over_limit_approved_by IS NULL AND x.manual > 0
      AND NOT EXISTS (SELECT 1 FROM tag_deposits d WHERE d.consumption_id = c.id)
    GROUP BY s.id, m.id HAVING sum(x.manual) > ${MANUAL_CONSUME_SELF_LIMIT_CENTS}
    ORDER BY last_at, s.id, m.id`;
  const out: SettlementAnomaly[] = [];
  const tz = storeTimeZone();
  for (const r of rows) {
    if (can(await subjectOf(db, r), 'consume.reverse')) continue;
    const [from, to] = [r.firstAt, r.lastAt].map((at) => clockIn(tz, new Date(at)));
    const docs = `${r.docNos.slice(0, SPLIT_DOCS).join('、')}${r.docNos.length > SPLIT_DOCS ? ` 等 ${r.docNos.length} 笔` : ''}`;
    out.push({
      kind: 'manual_consume_split',
      at: r.lastAt,
      docNo: null,
      memberName: r.memberName,
      memberId: Number(r.memberId),
      amount: Number(r.amount),
      staffId: Number(r.staffId),
      staffName: r.staffName,
      description: `给会员「${r.memberName}」（${r.memberNo}）手填金额扣储值 ${r.count} 笔，合计 ${formatYuan(Number(r.amount))}，${from === to ? from : `${from}–${to}`}，都没有当场授权（单笔超过 ${formatYuan(MANUAL_CONSUME_SELF_LIMIT_CENTS)} 才要） · 单号 ${docs} · ${r.staffName}`,
    });
  }
  return out;
}
