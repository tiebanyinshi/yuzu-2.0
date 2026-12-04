-- 8.3.34 团购券收款前登记与整单减免均摊（店主 2026-12-03《发卡台与收银台优化 PRD》I19；docs/CASHIER_V8326.md 第 21 节）：
--   · 团购券收款前登记 visit_group_buys：收银台在账单上扫券（接了平台的先验券核销，没接的手输），写明这张券抵哪位客人的门票、
--     或抵账单上的哪几项（都不写是通用代金券）；结账时这几张一起结，按登记写团购券记录 group_buy_coupons 与收款；
--     抵掉的门票、明细不再打会员折扣、不再用券和次卡，整单打折、减免也不再算到抵掉的那部分上；
--   · 团购券记录加 bound_line_ids：结账时这张券抵的明细（门票那一行结账时才有，挂上账单以后记进来）；
--     结账时的部门营业额快照 yuzu_snapshot_checkout_items 换成新版：整单优惠 / 免单的分摊基数扣掉团购券抵掉的金额（门店券、会员折扣照旧）；
--   · 操作编号与「确认作废」加 group_buy_hold、group_buy_hold_remove（照 162 的写法，读出当时的约束再 OR 上）。
-- 新表的约束直接写；旧表新加的约束先 NOT VALID，815（不在事务里）再 VALIDATE。
-- 风险已知：新建一张表、团购券记录加一列（没有默认值，不重写表）、换快照函数（只影响以后结的账，已有的快照不重算）、放宽两条约束。
-- 回滚：docs/rollback/814_group_buy_holds.down.sql（先执行 815 的）。

CREATE TABLE visit_group_buys (
  id                  bigserial PRIMARY KEY,
  store_id            bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  visit_id            bigint NOT NULL REFERENCES visits (id),
  platform            text NOT NULL CHECK (platform IN ('meituan', 'dianping', 'douyin', 'other')),
  code                text NOT NULL CHECK (code ~ '^[0-9A-Z]{6,64}$'),
  deal_name           text NOT NULL DEFAULT '' CHECK (char_length(deal_name) <= 48),
  face_cents          bigint NOT NULL CHECK (face_cents BETWEEN 1 AND 100000000),
  cover_ticket        boolean NOT NULL DEFAULT false,
  line_ids            bigint[] CHECK (line_ids IS NULL OR cardinality(line_ids) BETWEEN 1 AND 50),
  verification_id     bigint REFERENCES platform_verifications (id),
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'used', 'removed')),
  checkout_id         bigint REFERENCES checkouts (id),
  group_buy_coupon_id bigint REFERENCES group_buy_coupons (id),
  client_key          uuid NOT NULL UNIQUE,
  business_date       date NOT NULL,
  created_by          bigint NOT NULL REFERENCES staff (id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  removed_by          bigint REFERENCES staff (id),
  removed_at          timestamptz,
  remove_reason       text CHECK (remove_reason IS NULL OR char_length(btrim(remove_reason)) BETWEEN 2 AND 60),
  CHECK ((status = 'used') = (checkout_id IS NOT NULL AND group_buy_coupon_id IS NOT NULL)),
  CHECK ((status = 'removed') = (removed_by IS NOT NULL AND removed_at IS NOT NULL AND remove_reason IS NOT NULL))
);
COMMENT ON TABLE visit_group_buys IS '团购券收款前登记（8.3.34 I19）：收银台在账单上扫的团购券，抵哪位客人的门票或账单上的哪几项；结账时一起结、记成团购券记录。金额单位分；只追加，只能从登记变成已结账或撤掉（反结账时回到登记）';
COMMENT ON COLUMN visit_group_buys.store_id IS '门店';
COMMENT ON COLUMN visit_group_buys.visit_id IS '登记在哪位客人（来访）的账单上';
COMMENT ON COLUMN visit_group_buys.platform IS 'meituan 美团 / dianping 大众点评 / douyin 抖音 / other 其他';
COMMENT ON COLUMN visit_group_buys.code IS '规范化后的完整券码（去掉空格与连字符、字母大写）';
COMMENT ON COLUMN visit_group_buys.deal_name IS '团购项目（验券的是平台给的，手输的选填）';
COMMENT ON COLUMN visit_group_buys.face_cents IS '面值（验券的是平台给的面值合计，手输的是收银员填的）；结账时抵扣 = 面值与能抵的较小的那个，不让收银员改小；单位：分';
COMMENT ON COLUMN visit_group_buys.cover_ticket IS '抵这位客人的门票';
COMMENT ON COLUMN visit_group_buys.line_ids IS '抵这位客人账单上的哪几项（bill_lines.id）；可以和门票一起抵（套餐），都不写是通用代金券';
COMMENT ON COLUMN visit_group_buys.verification_id IS '接了平台的：先验券核销的那一次（结账时照旧核对、记上用掉）';
COMMENT ON COLUMN visit_group_buys.status IS 'active 登记着 / used 已结账 / removed 撤掉';
COMMENT ON COLUMN visit_group_buys.checkout_id IS '已结账：结在哪张结账单';
COMMENT ON COLUMN visit_group_buys.group_buy_coupon_id IS '已结账：记成的那一条团购券记录';
COMMENT ON COLUMN visit_group_buys.client_key IS '登记的操作编号（group_buy_hold）';
COMMENT ON COLUMN visit_group_buys.business_date IS '登记时的营业日';
COMMENT ON COLUMN visit_group_buys.created_by IS '登记的人';
COMMENT ON COLUMN visit_group_buys.removed_by IS '撤掉的人';
COMMENT ON COLUMN visit_group_buys.remove_reason IS '撤掉的原因';
-- 同一张券同时只能登记一次（撤掉、结账以后才能再登记；结账后的重复由团购券记录的唯一索引兜底）
CREATE UNIQUE INDEX visit_group_buys_code_live ON visit_group_buys (platform, code) WHERE status = 'active';
CREATE INDEX visit_group_buys_visit_live ON visit_group_buys (visit_id, id) WHERE status = 'active';
CREATE INDEX visit_group_buys_visit_id_fk_idx ON visit_group_buys (visit_id);
CREATE INDEX visit_group_buys_store_id_fk_idx ON visit_group_buys (store_id);
CREATE INDEX visit_group_buys_verification_id_fk_idx ON visit_group_buys (verification_id) WHERE verification_id IS NOT NULL;
CREATE INDEX visit_group_buys_checkout_id_fk_idx ON visit_group_buys (checkout_id) WHERE checkout_id IS NOT NULL;
CREATE INDEX visit_group_buys_group_buy_coupon_id_fk_idx ON visit_group_buys (group_buy_coupon_id) WHERE group_buy_coupon_id IS NOT NULL;
CREATE INDEX visit_group_buys_created_by_fk_idx ON visit_group_buys (created_by);
CREATE INDEX visit_group_buys_removed_by_fk_idx ON visit_group_buys (removed_by) WHERE removed_by IS NOT NULL;
-- 一次验券只能登记在一处（结账、撤掉以后照旧能挂到下一次）
CREATE UNIQUE INDEX visit_group_buys_verification_live ON visit_group_buys (verification_id) WHERE verification_id IS NOT NULL AND status = 'active';
-- 登记着的明细（会员折扣、券、次卡排除它们时按明细查）
CREATE INDEX visit_group_buys_lines_live ON visit_group_buys USING gin (line_ids) WHERE status = 'active';

CREATE FUNCTION yuzu_group_buy_hold_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '团购券登记只追加，不能删除；请撤掉并写原因' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'active' THEN
      RAISE EXCEPTION '新登记的团购券必须是登记着的状态' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.store_id, NEW.visit_id, NEW.platform, NEW.code, NEW.deal_name, NEW.face_cents, NEW.cover_ticket, NEW.line_ids,
      NEW.verification_id, NEW.client_key, NEW.business_date, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.store_id, OLD.visit_id, OLD.platform, OLD.code, OLD.deal_name, OLD.face_cents, OLD.cover_ticket, OLD.line_ids,
      OLD.verification_id, OLD.client_key, OLD.business_date, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '团购券登记只能撤掉或结账，内容不能改' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'active' AND NEW.status IN ('used', 'removed') THEN
    RETURN NEW;
  END IF;
  -- 反结账（同一个事务打开 yuzu.reopen）：结了账的回到登记，重新结账时再一起结
  IF OLD.status = 'used' AND NEW.status = 'active' AND NEW.checkout_id IS NULL AND NEW.group_buy_coupon_id IS NULL
     AND current_setting('yuzu.reopen', true) = 'on' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '团购券登记只能撤掉或结账，内容不能改' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER visit_group_buys_guard BEFORE INSERT OR UPDATE OR DELETE ON visit_group_buys
  FOR EACH ROW EXECUTE FUNCTION yuzu_group_buy_hold_guard();

-- 团购券记录：结账时这张券抵的明细
ALTER TABLE group_buy_coupons ADD COLUMN bound_line_ids bigint[];
ALTER TABLE group_buy_coupons ADD CONSTRAINT group_buy_coupons_bound_line_ids_check
  CHECK (bound_line_ids IS NULL OR cardinality(bound_line_ids) BETWEEN 1 AND 50) NOT VALID;
COMMENT ON COLUMN group_buy_coupons.bound_line_ids IS '8.3.34：这张券抵的明细（bill_lines.id，门票是结账时挂上的那一行）；空的是通用代金券。整单优惠的分摊不再算到这部分上';
CREATE INDEX group_buy_coupons_bound_lines_live ON group_buy_coupons USING gin (bound_line_ids) WHERE status = 'active' AND bound_line_ids IS NOT NULL;

-- 部门营业额快照（530 那一版之上）：团购券抵掉的明细先扣掉，整单优惠 / 免单只按剩下的金额分摊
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

DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression
      FROM pg_constraint
     WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NULL THEN
      RAISE EXCEPTION '找不到 %.%_op_type_check 约束', t, t;
    END IF;
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''group_buy_hold'', ''group_buy_hold_remove'')) NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;
