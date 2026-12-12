-- 回滚 876_group_deal_checkout.sql（团队套餐第二期：结账按成交价收，店主 2026-12-11）。先回滚 877；先停服务、先备份；只在回到这一版以前的版本时执行。
-- 已经记过「团队套餐」「保底差额」明细或团队套餐的自动折扣时中止：明细与折扣只追加、不能删改，旧版不认这几样。
-- 两条约束改回以后在同一个事务里校验（VALIDATE），回滚完与 877 校验过的状态一样，不留 NOT VALID；部门营业额快照函数改回 814 那一版。
BEGIN;
DO $$
DECLARE expression text;
BEGIN
  IF EXISTS (SELECT 1 FROM bill_lines WHERE charge_kind IN ('group_package', 'group_min')) THEN
    RAISE EXCEPTION '已经记过团队套餐或保底差额的明细，不能回滚 876（明细只追加、不能删改）';
  END IF;
  IF EXISTS (SELECT 1 FROM bill_line_discounts WHERE rule = 'group_package') THEN
    RAISE EXCEPTION '已经有团队套餐的自动折扣，不能回滚 876（单项打折记录不能删、不能改规则）';
  END IF;
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'bill_lines'::regclass AND conname = 'bill_lines_charge_kind_check';
  IF expression IS NOT NULL THEN
    expression := replace(replace(expression, ' OR (charge_kind = ''group_package''::text)', ''), ' OR (charge_kind = ''group_min''::text)', '');
    ALTER TABLE bill_lines DROP CONSTRAINT bill_lines_charge_kind_check;
    EXECUTE format('ALTER TABLE bill_lines ADD CONSTRAINT bill_lines_charge_kind_check CHECK (%s) NOT VALID', expression);
    ALTER TABLE bill_lines VALIDATE CONSTRAINT bill_lines_charge_kind_check;
  END IF;
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'bill_line_discounts'::regclass AND conname = 'bill_line_discounts_rule_check';
  IF expression IS NOT NULL THEN
    expression := replace(expression, ' OR (rule = ''group_package''::text)', '');
    ALTER TABLE bill_line_discounts DROP CONSTRAINT bill_line_discounts_rule_check;
    EXECUTE format('ALTER TABLE bill_line_discounts ADD CONSTRAINT bill_line_discounts_rule_check CHECK (%s) NOT VALID', expression);
    ALTER TABLE bill_line_discounts VALIDATE CONSTRAINT bill_line_discounts_rule_check;
  END IF;
END $$;
COMMENT ON COLUMN bill_line_discounts.rule IS '8.2.8：系统按规则打的自动折扣（档 auto）是哪条规则：included_meal 含餐、buffet 自助、first_cup 首杯赠、round_off 手牌结账自动抹零（迁移 854）、play_pass 随门票结的娱乐与新生乐园门票（迁移 878）；人工打的为空';
-- 部门营业额快照改回 814 那一版
CREATE OR REPLACE FUNCTION yuzu_snapshot_checkout_items(p_checkout bigint, p_current boolean) RETURNS void LANGUAGE sql AS $$
  WITH c AS (SELECT id, created_at FROM checkouts WHERE id = p_checkout),
  cl AS (
    SELECT coalesce((SELECT coupon_lines FROM checkout_payments
                     WHERE checkout_id = p_checkout AND method IN ('store_coupon', 'member_discount')), '{}'::bigint[]) AS ids
  ),
  l AS (
    SELECT l.id AS line_id,
           CASE WHEN l.ticket_type_id IS NOT NULL THEN '门票'
                WHEN l.source = 'room' THEN '客房'
                WHEN uc.line_id IS NOT NULL THEN coalesce(nullif(sp.business_type, ''), '派对房')
                WHEN l.item_id IS NULL THEN '其他（手动金额、赔偿等）'
                ELSE coalesce(nullif(si.category, ''), '未分类') END AS category,
           CASE WHEN rc.kind = 'night' THEN '房费（全天房）' WHEN rc.kind = 'half_day' THEN '超时半天' WHEN rc.kind = 'block' THEN '钟点房'
                WHEN uc.kind = 'fee' THEN '房费' WHEN uc.kind = 'open_fee' THEN '开台费' ELSE l.name END AS name,
           l.quantity, l.amount, l.id = ANY (cl.ids) AS in_coupon,
           coalesce((SELECT d.list_amount - d.final_amount FROM bill_line_discounts d
                     WHERE d.line_id = l.id
                       AND CASE WHEN p_current THEN d.status = 'active'
                                ELSE d.created_at <= c.created_at AND (d.revoked_at IS NULL OR d.revoked_at > c.created_at) END
                     ORDER BY d.id DESC LIMIT 1), 0) AS ld
    FROM c CROSS JOIN cl JOIN checkout_bills cb ON cb.checkout_id = c.id
    JOIN bill_lines l ON l.bill_id = cb.bill_id
     AND CASE WHEN p_current THEN l.status = 'active'
              ELSE l.posted_at <= c.created_at AND (l.voided_at IS NULL OR l.voided_at > c.created_at) END
    LEFT JOIN service_items si ON si.id = l.item_id
    LEFT JOIN room_stay_charges rc ON rc.line_id = l.id
    LEFT JOIN space_usage_charges uc ON uc.line_id = l.id
    LEFT JOIN space_usages su ON su.id = uc.usage_id
    LEFT JOIN spaces sp ON sp.id = su.space_id
  ),
  -- 8.3.34：这张结账单上抵了明细的团购券；每张券按它抵的几行此刻的金额（扣掉单项打折）比例摊到行上，每行不超过那一行的金额
  g AS (
    SELECT gb.id, gb.amount, gb.bound_line_ids FROM group_buy_coupons gb, c
    WHERE gb.checkout_id = p_checkout AND gb.bound_line_ids IS NOT NULL
      AND CASE WHEN p_current THEN gb.status = 'active'
               ELSE gb.registered_at <= c.created_at AND (gb.voided_at IS NULL OR gb.voided_at > c.created_at) END
  ),
  gl AS (
    SELECT g.id AS coupon_id, g.amount AS coupon_amount, l.line_id, greatest(l.amount - l.ld, 0) AS net
    FROM g JOIN l ON l.line_id = ANY (g.bound_line_ids)
  ),
  gs AS (SELECT coupon_id, sum(net) AS net_total FROM gl GROUP BY coupon_id),
  go AS (
    SELECT gl.line_id,
           least(sum(CASE WHEN gs.net_total > 0 THEN (gl.net * least(gl.coupon_amount, gs.net_total)) / gs.net_total ELSE 0 END), max(gl.net))::bigint AS gc
    FROM gl JOIN gs ON gs.coupon_id = gl.coupon_id GROUP BY gl.line_id
  ),
  r AS (
    SELECT l.category, l.name, sum(l.quantity)::int AS quantity, sum(l.amount)::bigint AS amount, sum(l.ld)::bigint AS ld,
           coalesce(sum(l.amount) FILTER (WHERE l.in_coupon), 0)::bigint AS coupon_base,
           coalesce(sum(go.gc), 0)::bigint AS gc
    FROM l LEFT JOIN go ON go.line_id = l.line_id GROUP BY 1, 2
  ),
  d AS (
    SELECT coalesce(sum(amount) FILTER (WHERE method = 'discount'), 0)::bigint AS disc,
           coalesce(sum(amount) FILTER (WHERE method IN ('store_coupon', 'member_discount')), 0)::bigint AS coup
    FROM checkout_payments WHERE checkout_id = p_checkout
  ),
  -- 整单优惠的分摊基数：扣掉单项打折、团购券抵掉的；扣完是 0 的（不该有优惠）退回按扣单项打折以后的金额分摊
  t AS (
    SELECT coalesce(sum(amount - ld), 0)::bigint AS total, coalesce(sum(amount - ld - gc), 0)::bigint AS net_total,
           coalesce(sum(coupon_base), 0)::bigint AS coupon_total
    FROM r
  ),
  w AS (
    SELECT r.*, CASE WHEN t.net_total > 0 THEN r.amount - r.ld - r.gc ELSE r.amount - r.ld END AS base,
           CASE WHEN t.net_total > 0 THEN t.net_total ELSE t.total END AS base_total
    FROM r, t
  ),
  b AS (
    SELECT w.category, w.name, w.quantity, w.amount, w.ld, w.coupon_base,
           CASE WHEN w.base_total > 0 THEN (w.base * d.disc) / w.base_total ELSE 0 END AS share,
           CASE WHEN w.base_total > 0 THEN (w.base * d.disc) % w.base_total ELSE 0 END AS frac,
           CASE WHEN t.coupon_total > 0 THEN (w.coupon_base * d.coup) / t.coupon_total ELSE 0 END AS cshare,
           CASE WHEN t.coupon_total > 0 THEN (w.coupon_base * d.coup) % t.coupon_total ELSE 0 END AS cfrac
    FROM w, d, t
  ),
  ranked AS (
    SELECT b.*,
           row_number() OVER (ORDER BY b.frac DESC, b.amount DESC, b.category COLLATE "C", b.name COLLATE "C") AS rn,
           row_number() OVER (ORDER BY b.cfrac DESC, b.coupon_base DESC, b.category COLLATE "C", b.name COLLATE "C") AS crn
    FROM b
  ),
  left_over AS (
    SELECT d.disc - coalesce((SELECT sum(share) FROM b), 0) AS n,
           d.coup - coalesce((SELECT sum(cshare) FROM b), 0) AS cn
    FROM d
  )
  INSERT INTO checkout_items (checkout_id, category, name, quantity, amount, discount)
  SELECT p_checkout, x.category, x.name, x.quantity, x.amount,
         x.ld
         + x.share + CASE WHEN x.rn <= lo.n THEN 1 ELSE 0 END
         + x.cshare + CASE WHEN x.crn <= lo.cn AND x.coupon_base > 0 THEN 1 ELSE 0 END
  FROM ranked x, left_over lo
$$;
DELETE FROM schema_migrations WHERE version = '876_group_deal_checkout.sql';
COMMIT;
