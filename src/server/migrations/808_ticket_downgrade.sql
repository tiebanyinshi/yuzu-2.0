-- 8.3.31 门票一键降档与收银台的两个授权开关（店主 2026-12-03《发卡台与收银台优化 PRD》I16、D2；docs/CASHIER_V8326.md 第 15 节）：
--   · 来访加 ticket_segments_delta：门票在按在店时长算出的档数上降几档（0 不降，-1 降一档……），结账、核对、详情都按
--     max(1, 算出的档数 + 它) 算；只在店的时候能改，结账以后跟着来访一起不能再改（visits_guard）。
--   · 门票调整 visit_ticket_adjustments：每降一档记一行（降之前、之后各几档、各多少钱、原因、经办人、要授权时的授权人），只追加，
--     只能从有效变成已撤销（撤的是最近的那一档，来访的降档数跟着加回 1）。打折 / 赠送 / 改价（kind 另三种）给 8.3.32 用，表先按 PRD 建好。
--   · 当场授权加两种用途：bill_unlock（开关打开以后解开结账锁单）、ticket_downgrade（开关打开以后降档，或累计降超过一档）。
--   · 操作编号与「确认作废」加 ticket_downgrade、ticket_downgrade_revoke（照 162 的写法，读出当时的约束再 OR 上）。
-- 新表的外键随表建（表是空的）；旧表新加的约束先 NOT VALID，809（不在事务里）再 VALIDATE。
-- 风险已知：visits 加一列（常量默认值，不重写表）、新表、放宽三条约束，不改旧数据。回滚：docs/rollback/808_ticket_downgrade.down.sql（先执行 809 的）。

ALTER TABLE visits ADD COLUMN ticket_segments_delta smallint NOT NULL DEFAULT 0;
ALTER TABLE visits ADD CONSTRAINT visits_ticket_segments_delta_check CHECK (ticket_segments_delta BETWEEN -20 AND 0) NOT VALID;
COMMENT ON COLUMN visits.ticket_segments_delta IS '门票降几档（8.3.31 I16）：0 不降，-1 降一档；门票按 max(1, 在店时长算出的档数 + 它) 计价';

CREATE TABLE visit_ticket_adjustments (
  id                    bigserial PRIMARY KEY,
  store_id              bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  visit_id              bigint NOT NULL REFERENCES visits (id),
  kind                  text NOT NULL CHECK (kind IN ('downgrade_tier', 'discount', 'comp', 'override_price')),
  from_segments         smallint CHECK (from_segments IS NULL OR from_segments >= 1),
  to_segments           smallint CHECK (to_segments IS NULL OR to_segments >= 1),
  segments_delta        smallint CHECK (segments_delta IS NULL OR segments_delta BETWEEN -20 AND -1),
  discount_mode         text CHECK (discount_mode IN ('rate', 'amount', 'fixed', 'free')),
  rate_bp               integer CHECK (rate_bp IS NULL OR rate_bp BETWEEN 1 AND 9999),
  list_amount_cents     bigint NOT NULL CHECK (list_amount_cents >= 0),
  discount_amount_cents bigint NOT NULL CHECK (discount_amount_cents >= 0),
  reason                text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 2 AND 100),
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'applied')),
  operator_id           bigint NOT NULL REFERENCES staff (id),
  approved_by           bigint REFERENCES staff (id),
  grant_id              uuid UNIQUE REFERENCES auth_grants (id),
  client_key            uuid NOT NULL UNIQUE,
  business_date         date NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  revoked_by            bigint REFERENCES staff (id),
  revoked_at            timestamptz,
  revoke_reason         text CHECK (revoke_reason IS NULL OR char_length(btrim(revoke_reason)) BETWEEN 2 AND 60),
  bill_line_discount_id bigint REFERENCES bill_line_discounts (id),
  -- 降档：降之前、之后的档数（差一档）、降完以后来访的降档数都要有，没有打折的几项
  CHECK ((kind = 'downgrade_tier') = (from_segments IS NOT NULL AND to_segments IS NOT NULL AND segments_delta IS NOT NULL)),
  CHECK (kind <> 'downgrade_tier' OR (to_segments = from_segments - 1 AND discount_mode IS NULL AND rate_bp IS NULL)),
  CHECK (kind = 'downgrade_tier' OR discount_mode IS NOT NULL),
  CHECK (discount_amount_cents <= list_amount_cents),
  CHECK ((approved_by IS NULL) = (grant_id IS NULL)),
  CHECK ((status = 'revoked') = (revoked_by IS NOT NULL AND revoked_at IS NOT NULL AND revoke_reason IS NOT NULL)),
  CHECK ((status = 'applied') = (bill_line_discount_id IS NOT NULL))
);
COMMENT ON TABLE visit_ticket_adjustments IS '门票调整（8.3.31 I16）：在店门票的一键降档（每降一档一行），以及 8.3.32 起的门票打折 / 赠送 / 改价。金额单位分；只追加，只能从有效变成已撤销（或打折类结账时记成已结账）';
COMMENT ON COLUMN visit_ticket_adjustments.store_id IS '门店';
COMMENT ON COLUMN visit_ticket_adjustments.visit_id IS '哪位客人（来访）的门票';
COMMENT ON COLUMN visit_ticket_adjustments.kind IS 'downgrade_tier 降一档 / discount 打折 / comp 赠送 / override_price 改价';
COMMENT ON COLUMN visit_ticket_adjustments.from_segments IS '降档：降之前按几档算（每 12 小时一档）';
COMMENT ON COLUMN visit_ticket_adjustments.to_segments IS '降档：降之后按几档算（= 降之前 − 1）';
COMMENT ON COLUMN visit_ticket_adjustments.segments_delta IS '降档：降完以后来访一共降了几档（-1、-2……）；撤销只能撤最近的那一档';
COMMENT ON COLUMN visit_ticket_adjustments.discount_mode IS '打折类：rate 按折扣 / amount 减一个数 / fixed 改成一个价 / free 赠送';
COMMENT ON COLUMN visit_ticket_adjustments.rate_bp IS '打折类按折扣：收原价的万分之几';
COMMENT ON COLUMN visit_ticket_adjustments.list_amount_cents IS '调整那一刻的门票原价（分；降档为降之前的价）';
COMMENT ON COLUMN visit_ticket_adjustments.discount_amount_cents IS '调整那一刻少收多少（分；降档为降之前、之后两档的差价）';
COMMENT ON COLUMN visit_ticket_adjustments.reason IS '原因';
COMMENT ON COLUMN visit_ticket_adjustments.status IS 'active 有效 / revoked 已撤销 / applied 已结账（打折类记成了那一行门票的单项折扣）';
COMMENT ON COLUMN visit_ticket_adjustments.operator_id IS '经办人';
COMMENT ON COLUMN visit_ticket_adjustments.approved_by IS '当场授权的人（不用授权的为空）';
COMMENT ON COLUMN visit_ticket_adjustments.grant_id IS '当场授权的编号（只能用一次）';
COMMENT ON COLUMN visit_ticket_adjustments.client_key IS '操作编号（同一编号只记一次）';
COMMENT ON COLUMN visit_ticket_adjustments.business_date IS '营业日';
COMMENT ON COLUMN visit_ticket_adjustments.created_at IS '记的时间';
COMMENT ON COLUMN visit_ticket_adjustments.revoked_by IS '撤销的人';
COMMENT ON COLUMN visit_ticket_adjustments.revoked_at IS '撤销的时间';
COMMENT ON COLUMN visit_ticket_adjustments.revoke_reason IS '撤销的原因';
COMMENT ON COLUMN visit_ticket_adjustments.bill_line_discount_id IS '打折类结账时记成的那一条单项折扣';

CREATE INDEX visit_ticket_adjustments_visit_idx ON visit_ticket_adjustments (visit_id, id);
CREATE INDEX visit_ticket_adjustments_store_idx ON visit_ticket_adjustments (store_id);
CREATE INDEX visit_ticket_adjustments_operator_idx ON visit_ticket_adjustments (operator_id);
CREATE INDEX visit_ticket_adjustments_approved_by_idx ON visit_ticket_adjustments (approved_by) WHERE approved_by IS NOT NULL;
CREATE INDEX visit_ticket_adjustments_revoked_by_idx ON visit_ticket_adjustments (revoked_by) WHERE revoked_by IS NOT NULL;
CREATE INDEX visit_ticket_adjustments_line_discount_idx ON visit_ticket_adjustments (bill_line_discount_id) WHERE bill_line_discount_id IS NOT NULL;
CREATE INDEX visit_ticket_adjustments_date_idx ON visit_ticket_adjustments (business_date);
-- 打折类：同一位客人同时只有一条有效的；降档：同一位客人每个降档数只有一条有效的（撤销只撤最近的那一档）
CREATE UNIQUE INDEX visit_ticket_adjustments_discount_uq ON visit_ticket_adjustments (visit_id) WHERE kind <> 'downgrade_tier' AND status = 'active';
CREATE UNIQUE INDEX visit_ticket_adjustments_downgrade_uq ON visit_ticket_adjustments (visit_id, segments_delta) WHERE kind = 'downgrade_tier' AND status = 'active';

CREATE FUNCTION yuzu_ticket_adjustment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '门票调整只追加，不能删除；请撤销并写原因' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'active' THEN
      RAISE EXCEPTION '新记的门票调整必须是有效状态' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'active' AND NEW.status IN ('revoked', 'applied')
     AND (NEW.id, NEW.store_id, NEW.visit_id, NEW.kind, NEW.from_segments, NEW.to_segments, NEW.segments_delta, NEW.discount_mode, NEW.rate_bp,
          NEW.list_amount_cents, NEW.discount_amount_cents, NEW.reason, NEW.operator_id, NEW.approved_by, NEW.grant_id, NEW.client_key,
          NEW.business_date, NEW.created_at)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.store_id, OLD.visit_id, OLD.kind, OLD.from_segments, OLD.to_segments, OLD.segments_delta, OLD.discount_mode, OLD.rate_bp,
          OLD.list_amount_cents, OLD.discount_amount_cents, OLD.reason, OLD.operator_id, OLD.approved_by, OLD.grant_id, OLD.client_key,
          OLD.business_date, OLD.created_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '门票调整只能撤销或在结账时记成单项折扣，内容不能改' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER visit_ticket_adjustments_guard BEFORE INSERT OR UPDATE OR DELETE ON visit_ticket_adjustments
  FOR EACH ROW EXECUTE FUNCTION yuzu_ticket_adjustment_guard();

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
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''ticket_downgrade'', ''ticket_downgrade_revoke'')) NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;

  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'auth_grants'::regclass AND conname = 'auth_grants_purpose_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原授权用途约束不存在'; END IF;
  ALTER TABLE auth_grants DROP CONSTRAINT auth_grants_purpose_check;
  EXECUTE format('ALTER TABLE auth_grants ADD CONSTRAINT auth_grants_purpose_check CHECK ((%s) OR purpose IN (''bill_unlock'', ''ticket_downgrade'')) NOT VALID', expression);
END $$;
