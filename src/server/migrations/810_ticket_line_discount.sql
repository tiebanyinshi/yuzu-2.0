-- 8.3.32 门票打折 / 赠送 / 改价（店主 2026-12-03《发卡台与收银台优化 PRD》I16；docs/CASHIER_V8326.md 第 17 节）：
--   · 门票调整 visit_ticket_adjustments（808 已建）开始记打折类（discount 打折 / comp 赠送 / override_price 改价）：加打折人当时的折扣档
--     tier 与那一档的下限 floor_pct（与单项打折同一套），结账时照着记成门票那一行的单项折扣 bill_line_discounts；
--   · 保护触发器换函数：新加的两列也不能改；结账单反结账（只有反结账的事务打开 yuzu.reopen）时，已结账的打折回到有效（门票那一行作废，
--     重新结账时再记一次），其余照旧只能撤销或记成已结账；
--   · 操作编号与「确认作废」加 ticket_discount、ticket_discount_revoke，当场授权加用途 ticket_line_discount（照 162 的写法，读出当时的约束再 OR 上）。
-- 旧表新加的约束先 NOT VALID，811（不在事务里）再 VALIDATE。
-- 风险已知：门票调整加两列（没有默认值，不重写表）、换一个触发器函数、放宽三条约束，不改旧数据。回滚：docs/rollback/810_ticket_line_discount.down.sql（先执行 811 的）。

ALTER TABLE visit_ticket_adjustments ADD COLUMN tier text;
ALTER TABLE visit_ticket_adjustments ADD COLUMN floor_pct smallint;
COMMENT ON COLUMN visit_ticket_adjustments.tier IS '打折类（8.3.32）：打折人当时的折扣档 cashier / duty / lead / owner（与单项打折同一套）；降档为空';
COMMENT ON COLUMN visit_ticket_adjustments.floor_pct IS '打折类（8.3.32）：打折人当时那一档的下限（收原价的百分之几），超了要当场授权；降档为空';
ALTER TABLE visit_ticket_adjustments ADD CONSTRAINT visit_ticket_adjustments_tier_check
  CHECK ((kind = 'downgrade_tier') = (tier IS NULL AND floor_pct IS NULL)
         AND (tier IS NULL OR tier IN ('cashier', 'duty', 'lead', 'owner'))
         AND (floor_pct IS NULL OR floor_pct BETWEEN 0 AND 100)) NOT VALID;

CREATE OR REPLACE FUNCTION yuzu_ticket_adjustment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF (NEW.id, NEW.store_id, NEW.visit_id, NEW.kind, NEW.from_segments, NEW.to_segments, NEW.segments_delta, NEW.discount_mode, NEW.rate_bp,
      NEW.list_amount_cents, NEW.discount_amount_cents, NEW.reason, NEW.operator_id, NEW.approved_by, NEW.grant_id, NEW.client_key,
      NEW.business_date, NEW.created_at, NEW.tier, NEW.floor_pct)
     IS DISTINCT FROM
     (OLD.id, OLD.store_id, OLD.visit_id, OLD.kind, OLD.from_segments, OLD.to_segments, OLD.segments_delta, OLD.discount_mode, OLD.rate_bp,
      OLD.list_amount_cents, OLD.discount_amount_cents, OLD.reason, OLD.operator_id, OLD.approved_by, OLD.grant_id, OLD.client_key,
      OLD.business_date, OLD.created_at, OLD.tier, OLD.floor_pct) THEN
    RAISE EXCEPTION '门票调整只能撤销或在结账时记成单项折扣，内容不能改' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'active' AND NEW.status IN ('revoked', 'applied') THEN
    RETURN NEW;
  END IF;
  -- 8.3.32：反结账（同一个事务打开 yuzu.reopen）时，已结账的打折回到有效，重新结账时再记成单项折扣
  IF OLD.status = 'applied' AND NEW.status = 'active' AND NEW.bill_line_discount_id IS NULL AND OLD.kind <> 'downgrade_tier'
     AND current_setting('yuzu.reopen', true) = 'on' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '门票调整只能撤销或在结账时记成单项折扣，内容不能改' USING ERRCODE = 'P0001';
END $$;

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
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''ticket_discount'', ''ticket_discount_revoke'')) NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;

  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'auth_grants'::regclass AND conname = 'auth_grants_purpose_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原授权用途约束不存在'; END IF;
  ALTER TABLE auth_grants DROP CONSTRAINT auth_grants_purpose_check;
  EXECUTE format('ALTER TABLE auth_grants ADD CONSTRAINT auth_grants_purpose_check CHECK ((%s) OR purpose = ''ticket_line_discount'') NOT VALID', expression);
END $$;
