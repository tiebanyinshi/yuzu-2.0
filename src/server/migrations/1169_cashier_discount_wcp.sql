-- 收银台优惠权限重构（店主 2026-12-27 确认开发，设计 docs/CASHIER_DISCOUNT_WCP.md，PENDING_DECISIONS WCP-D1–WCP-D7）：
--   1. coupon_templates 与 benefits 新增 stackable boolean NOT NULL DEFAULT false（可与其他优惠同享开关，老数据默认关 = 不同享）；
--   2. 增量扩展 bill_line_discounts_tier_check 与 visit_ticket_adjustments_tier_check，在原约束上 OR 追加 WCP 四层级键
--      'staff' / 'dept_lead' / 'gmo' / 'president'（保留历史键 'cashier' / 'duty' / 'lead' / 'owner' 与 'auto' 兼容存量行），
--      先 NOT VALID，校验放在 1170_cashier_discount_wcp_validate.sql；
--   3. 更新 yuzu_snapshot_checkout_items：当可同享券/会员折扣（store_coupon / member_discount）与整单优惠（discount）同单时，
--      整单优惠的分摊基数扣除被券/会员折扣命中的明细原价（coupon_base），严格不折上折且保证分摊合计等于优惠总额。
-- 风险已知：两张表新增带常量默认值的 NOT NULL 布尔列（PG 11+ 元数据变更不重写表）、放宽两条 CHECK 约束（先 NOT VALID）、重建函数，不修改已有历史业务数据。
-- 回滚：先执行 docs/rollback/1170_cashier_discount_wcp_validate.down.sql，再执行 docs/rollback/1169_cashier_discount_wcp.down.sql。

-- 风险已知：PG 11+ ADD COLUMN boolean NOT NULL DEFAULT false 为常量默认值，仅更新表元数据不重写表，既有券模板全部默认不同享（false）
ALTER TABLE coupon_templates ADD COLUMN stackable boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN coupon_templates.stackable IS '2026-12-27 收银台优惠权限重构：是否可与收银台人工优惠（单项折/赠、门票折/赠、整单减免/打折）同单同享；false 不同享（默认），true 允许同单且严格不折上折';

-- 风险已知：PG 11+ ADD COLUMN boolean NOT NULL DEFAULT false 为常量默认值，仅更新表元数据不重写表，既有会员权益全部默认不同享（false）
ALTER TABLE benefits ADD COLUMN stackable boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN benefits.stackable IS '2026-12-27 收银台优惠权限重构：折扣类会员权益是否可与收银台人工优惠同单同享；false 不同享（默认），true 允许同单且严格不折上折';

DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'bill_line_discounts'::regclass AND conname = 'bill_line_discounts_tier_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原 bill_line_discounts_tier_check 约束不存在'; END IF;
  IF expression NOT LIKE '%dept_lead%' THEN
    ALTER TABLE bill_line_discounts DROP CONSTRAINT bill_line_discounts_tier_check;
    EXECUTE format(
      'ALTER TABLE bill_line_discounts ADD CONSTRAINT bill_line_discounts_tier_check CHECK ((%s) OR tier IN (''staff'', ''dept_lead'', ''gmo'', ''president'')) NOT VALID',
      expression
    );
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'visit_ticket_adjustments'::regclass AND conname = 'visit_ticket_adjustments_tier_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原 visit_ticket_adjustments_tier_check 约束不存在'; END IF;
  IF expression NOT LIKE '%dept_lead%' THEN
    ALTER TABLE visit_ticket_adjustments DROP CONSTRAINT visit_ticket_adjustments_tier_check;
    EXECUTE format(
      'ALTER TABLE visit_ticket_adjustments ADD CONSTRAINT visit_ticket_adjustments_tier_check CHECK ((%s) OR (kind <> ''downgrade_tier'' AND tier IN (''staff'', ''dept_lead'', ''gmo'', ''president'') AND floor_pct BETWEEN 0 AND 100)) NOT VALID',
      expression
    );
  END IF;
END $$;

COMMENT ON COLUMN bill_line_discounts.tier IS '打折人当时的折扣层级：WCP 四层级 staff 部门员工 / dept_lead 部门负责人 / gmo 总经办成员 / president 总裁；auto 系统自动折扣；历史行保留旧键 cashier / duty / lead / owner';
COMMENT ON COLUMN visit_ticket_adjustments.tier IS '打折类（8.3.32，2026-12-27 对齐 WCP 四层级）：staff / dept_lead / gmo / president（历史行保留 cashier / duty / lead / owner）；降档为空';

CREATE OR REPLACE FUNCTION yuzu_snapshot_checkout_items(p_checkout bigint, p_current boolean) RETURNS void LANGUAGE sql AS $$
  WITH c AS (SELECT id, created_at FROM checkouts WHERE id = p_checkout),
  cl AS (
    SELECT coalesce((SELECT coupon_lines FROM checkout_payments
                     WHERE checkout_id = p_checkout AND method IN ('store_coupon', 'member_discount')), '{}'::bigint[]) AS ids
  ),
  l AS (
    SELECT l.id AS line_id,
           CASE WHEN l.charge_kind IN ('group_package', 'group_min') THEN '团队套餐'
                WHEN l.ticket_type_id IS NOT NULL THEN '门票'
                WHEN l.source = 'room' THEN coalesce(l.room_department, '客房')
                WHEN uc.line_id IS NOT NULL THEN coalesce(nullif(btrim(su.price->>'department'), ''), nullif(sp.business_type, ''), '派对房')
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
  -- 整单优惠的分摊基数：扣掉单项打折、团购券抵掉的，以及可同享券/会员折扣命中行原价（不折上折）；扣完是 0 的逐级退回
  t AS (
    SELECT coalesce(sum(amount - ld), 0)::bigint AS total,
           coalesce(sum(amount - ld - gc), 0)::bigint AS net_total,
           coalesce(sum(greatest(amount - ld - gc - CASE WHEN d.coup > 0 THEN coupon_base ELSE 0 END, 0)), 0)::bigint AS stack_net_total,
           coalesce(sum(coupon_base), 0)::bigint AS coupon_total
    FROM r, d
  ),
  w AS (
    SELECT r.*,
           CASE WHEN d.coup > 0 AND t.stack_net_total > 0 THEN greatest(r.amount - r.ld - r.gc - r.coupon_base, 0)
                WHEN t.net_total > 0 THEN r.amount - r.ld - r.gc
                ELSE r.amount - r.ld END AS base,
           CASE WHEN d.coup > 0 AND t.stack_net_total > 0 THEN t.stack_net_total
                WHEN t.net_total > 0 THEN t.net_total
                ELSE t.total END AS base_total
    FROM r, d, t
  ),
  b AS (
    SELECT w.category, w.name, w.quantity, w.amount, w.ld, w.base, w.coupon_base,
           CASE WHEN w.base_total > 0 THEN (w.base * d.disc) / w.base_total ELSE 0 END AS share,
           CASE WHEN w.base_total > 0 THEN (w.base * d.disc) % w.base_total ELSE 0 END AS frac,
           CASE WHEN t.coupon_total > 0 THEN (w.coupon_base * d.coup) / t.coupon_total ELSE 0 END AS cshare,
           CASE WHEN t.coupon_total > 0 THEN (w.coupon_base * d.coup) % t.coupon_total ELSE 0 END AS cfrac
    FROM w, d, t
  ),
  ranked AS (
    SELECT b.*,
           row_number() OVER (ORDER BY (b.base > 0) DESC, b.frac DESC, b.base DESC, b.amount DESC, b.category COLLATE "C", b.name COLLATE "C") AS rn,
           row_number() OVER (ORDER BY (b.coupon_base > 0) DESC, b.cfrac DESC, b.coupon_base DESC, b.category COLLATE "C", b.name COLLATE "C") AS crn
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
         + x.share + CASE WHEN x.rn <= lo.n AND x.base > 0 THEN 1 ELSE 0 END
         + x.cshare + CASE WHEN x.crn <= lo.cn AND x.coupon_base > 0 THEN 1 ELSE 0 END
  FROM ranked x, left_over lo
$$;
