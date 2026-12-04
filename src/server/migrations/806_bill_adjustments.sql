-- 8.3.30 收银台「整单调整」落库与本人撤销（店主 2026-12-03《发卡台与收银台优化 PRD》I17；docs/CASHIER_V8326.md 第 13 节）：
-- 原来整单打折、整单减免、抹零只记在收银台页面上，收款时才请经理授权，刷新、换电脑就没了，操作记录里也看不到。
-- 现在记成一条「整单调整」：记的时候就请经理当场授权（核销授权），挂在这次要一起结的几张手牌上；结账时按它记一笔「优惠」（不再另要授权），
-- 结账前打的人自己（或有更正权限的人）能撤销。同一张手牌同时只有一条有效的。
-- 操作编号与「确认作废」加 bill_adjustment、bill_adjustment_revoke（照 162 的写法，读出当时的约束再 OR 上）。
-- 新表的外键随表建（表是空的）；两张旧表的类型约束先 NOT VALID，807（不在事务里）再 VALIDATE。
-- 风险已知：新表 + 加约束，不改旧数据。回滚：docs/rollback/806_bill_adjustments.down.sql（先执行 807 的）。

CREATE TABLE visit_bill_adjustments (
  id            bigserial PRIMARY KEY,
  store_id      bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  visit_id      bigint NOT NULL REFERENCES visits (id),
  visit_ids     bigint[] NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('bill_discount', 'bill_waiver')),
  rate_bp       integer CHECK (rate_bp IS NULL OR rate_bp BETWEEN 1 AND 9999),
  base_cents    integer NOT NULL CHECK (base_cents > 0),
  amount_cents  integer NOT NULL CHECK (amount_cents > 0),
  reason        text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 2 AND 100),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'applied')),
  operator_id   bigint NOT NULL REFERENCES staff (id),
  approved_by   bigint NOT NULL REFERENCES staff (id),
  grant_id      uuid NOT NULL UNIQUE REFERENCES auth_grants (id),
  client_key    uuid NOT NULL UNIQUE,
  business_date date NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  revoked_by    bigint REFERENCES staff (id),
  revoked_at    timestamptz,
  revoke_reason text CHECK (revoke_reason IS NULL OR char_length(btrim(revoke_reason)) BETWEEN 2 AND 60),
  checkout_id   bigint REFERENCES checkouts (id),
  CHECK (cardinality(visit_ids) BETWEEN 1 AND 30 AND visit_ids[1] = visit_id),
  CHECK (amount_cents < base_cents),
  CHECK ((kind = 'bill_discount') = (rate_bp IS NOT NULL)),
  CHECK ((status = 'revoked') = (revoked_by IS NOT NULL AND revoked_at IS NOT NULL AND revoke_reason IS NOT NULL)),
  CHECK ((status = 'applied') = (checkout_id IS NOT NULL))
);
COMMENT ON TABLE visit_bill_adjustments IS '整单调整（8.3.30 I17）：结账前的整单打折、整单减免（含抹零），记的时候经理当场授权；结账时记一笔「优惠」。金额单位分；只追加，只能从有效变成已撤销或已结账';
COMMENT ON COLUMN visit_bill_adjustments.store_id IS '门店';
COMMENT ON COLUMN visit_bill_adjustments.visit_id IS '挂在哪张手牌上：这次一起结的几张里来访编号最小的那张（= visit_ids 的第一个）';
COMMENT ON COLUMN visit_bill_adjustments.visit_ids IS '这次一起结的几张手牌（来访编号升序）；结账时要结的必须正好是这几张';
COMMENT ON COLUMN visit_bill_adjustments.kind IS 'bill_discount 整单打折（按折扣算出金额）/ bill_waiver 整单减免（直接减一个数，含抹零）';
COMMENT ON COLUMN visit_bill_adjustments.rate_bp IS '整单打折：收原价的万分之几（9000 = 九折）；减免为空';
COMMENT ON COLUMN visit_bill_adjustments.base_cents IS '记的时候这几张手牌的应收（分，已扣单项打折）；之后账单变了页面提示撤销重做';
COMMENT ON COLUMN visit_bill_adjustments.amount_cents IS '减掉多少（分）；结账时记一笔同样金额的「优惠」';
COMMENT ON COLUMN visit_bill_adjustments.reason IS '原因（打折的含折扣，例如「整单 9 折 · 老客」）';
COMMENT ON COLUMN visit_bill_adjustments.status IS 'active 有效 / revoked 已撤销 / applied 已结账（记进了结账单）';
COMMENT ON COLUMN visit_bill_adjustments.operator_id IS '记这一笔的人';
COMMENT ON COLUMN visit_bill_adjustments.approved_by IS '当场授权的人';
COMMENT ON COLUMN visit_bill_adjustments.grant_id IS '当场授权的编号（记的时候核销，只能用一次）';
COMMENT ON COLUMN visit_bill_adjustments.client_key IS '操作编号（同一编号只记一次）';
COMMENT ON COLUMN visit_bill_adjustments.business_date IS '营业日';
COMMENT ON COLUMN visit_bill_adjustments.created_at IS '记的时间';
COMMENT ON COLUMN visit_bill_adjustments.revoked_by IS '撤销的人（本人或有更正权限的人）';
COMMENT ON COLUMN visit_bill_adjustments.revoked_at IS '撤销的时间';
COMMENT ON COLUMN visit_bill_adjustments.revoke_reason IS '撤销的原因';
COMMENT ON COLUMN visit_bill_adjustments.checkout_id IS '记进了哪张结账单';

CREATE INDEX visit_bill_adjustments_visit_idx ON visit_bill_adjustments (visit_id, id);
CREATE INDEX visit_bill_adjustments_operator_idx ON visit_bill_adjustments (operator_id);
CREATE INDEX visit_bill_adjustments_approved_by_idx ON visit_bill_adjustments (approved_by);
CREATE INDEX visit_bill_adjustments_revoked_by_idx ON visit_bill_adjustments (revoked_by) WHERE revoked_by IS NOT NULL;
CREATE INDEX visit_bill_adjustments_checkout_idx ON visit_bill_adjustments (checkout_id) WHERE checkout_id IS NOT NULL;
CREATE INDEX visit_bill_adjustments_store_idx ON visit_bill_adjustments (store_id);
-- 有效的：同一张手牌（按挂的那张）只有一条；与别的手牌有没有交叉由应用在锁住这几张来访以后查（按 visit_ids 交叉查，GIN）
CREATE UNIQUE INDEX visit_bill_adjustments_active_uq ON visit_bill_adjustments (visit_id) WHERE status = 'active';
CREATE INDEX visit_bill_adjustments_active_ids_idx ON visit_bill_adjustments USING gin (visit_ids) WHERE status = 'active';

CREATE FUNCTION yuzu_bill_adjustment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '整单调整只追加，不能删除；请撤销并写原因' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'active' THEN
      RAISE EXCEPTION '新记的整单调整必须是有效状态' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'active' AND NEW.status IN ('revoked', 'applied')
     AND (NEW.id, NEW.store_id, NEW.visit_id, NEW.visit_ids, NEW.kind, NEW.rate_bp, NEW.base_cents, NEW.amount_cents, NEW.reason,
          NEW.operator_id, NEW.approved_by, NEW.grant_id, NEW.client_key, NEW.business_date, NEW.created_at)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.store_id, OLD.visit_id, OLD.visit_ids, OLD.kind, OLD.rate_bp, OLD.base_cents, OLD.amount_cents, OLD.reason,
          OLD.operator_id, OLD.approved_by, OLD.grant_id, OLD.client_key, OLD.business_date, OLD.created_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '整单调整只能撤销或在结账时记进结账单，内容不能改' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER visit_bill_adjustments_guard BEFORE INSERT OR UPDATE OR DELETE ON visit_bill_adjustments
  FOR EACH ROW EXECUTE FUNCTION yuzu_bill_adjustment_guard();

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
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''bill_adjustment'', ''bill_adjustment_revoke'')) NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;
