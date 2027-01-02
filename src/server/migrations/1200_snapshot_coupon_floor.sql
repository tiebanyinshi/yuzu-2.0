-- 一张团购券抵几项、剩下的整单免掉时结不了账（试营业前排查，2027-01-01）：
--   三份 ¥88 的果盘用一张 ¥50 的券抵，每份 16.666… 元。结账快照 yuzu_snapshot_checkout_items 把券摊到各行时每行各自四舍五入，
--   三行合计多出 1 分，整单优惠能摊的就少了 1 分，某一项分到的优惠比应收多 1 分，撞上 checkout_items 的约束，整笔结账被退回（422）。
--   这里照 1169 的定义重建，只改这一处取整：券摊到各行先舍去零头，差的几分按固定的先后各补 1 分，合计正好等于券抵的、每行不超过它的金额。
--   没有抵明细的团购券、除得尽、或四舍五入以后合计本来就正好的账单，结果与原来逐分相同（tests/checkout-snapshot-share.test.ts）；别的一字不改。
-- 风险已知：只重建函数，不加列、不加约束、不改已有数据；已经写好的结账快照（checkout_items）不重算，只影响以后的结账。
-- 回滚：docs/rollback/1200_snapshot_coupon_floor.down.sql（把函数换回 1169 的定义）。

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
  -- 一张券摊到几行（最大余数法，与 src/shared/kangmei-sales.ts 的 distributeInteger 同一条规则）：每行先取整数分、舍去零头，
  -- 还差的几分按舍去的零头从大到小、金额从大到小、明细先后，各补 1 分。几行加起来正好等于这张券抵的，每行不超过它的金额
  gp AS (
    SELECT gl.coupon_id, gl.line_id, gl.net, least(gl.coupon_amount, gs.net_total) AS take,
           div(gl.net * least(gl.coupon_amount, gs.net_total), gs.net_total) AS part,
           (gl.net * least(gl.coupon_amount, gs.net_total)) % gs.net_total AS frac
    FROM gl JOIN gs ON gs.coupon_id = gl.coupon_id WHERE gs.net_total > 0
  ),
  gr AS (
    SELECT gp.line_id, gp.net, gp.part,
           gp.take - sum(gp.part) OVER (PARTITION BY gp.coupon_id) AS n,
           row_number() OVER (PARTITION BY gp.coupon_id ORDER BY gp.frac DESC, gp.net DESC, gp.line_id) AS rn
    FROM gp
  ),
  go AS (
    SELECT gr.line_id, least(sum(gr.part + CASE WHEN gr.rn <= gr.n THEN 1 ELSE 0 END), max(gr.net))::bigint AS gc
    FROM gr GROUP BY gr.line_id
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
