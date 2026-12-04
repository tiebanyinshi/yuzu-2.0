-- 回滚 810_ticket_line_discount.sql（8.3.32 门票打折 / 赠送 / 改价；先执行 811_ticket_line_discount_validate.down.sql，单独执行这一份也一并撤掉 811）。
-- 先停服务、先备份；只在回到 8.3.31 时执行。
-- 会丢掉：在店客人门票上有效的打折（回滚前先在收银台恢复原价，或回滚后用整单减免补上）、两种新操作的编号与「确认作废」登记、
-- 新用途的授权凭据；已结账的门票打折已经记成单项折扣，照旧。门票调整里记过的打折类记录保留（8.3.31 只是不再读它们）。
BEGIN;
-- 在店客人有效的打折撤掉（8.3.31 的结账不认它们）；触发器先换回 808 的函数之前做
UPDATE visit_ticket_adjustments SET status = 'revoked', revoked_by = operator_id, revoked_at = now(), revoke_reason = '回滚到 8.3.31，门票打折撤下'
WHERE kind <> 'downgrade_tier' AND status = 'active';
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
ALTER TABLE visit_ticket_adjustments DROP CONSTRAINT IF EXISTS visit_ticket_adjustments_tier_check;
ALTER TABLE visit_ticket_adjustments DROP COLUMN IF EXISTS tier;
ALTER TABLE visit_ticket_adjustments DROP COLUMN IF EXISTS floor_pct;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type IN ('ticket_discount', 'ticket_discount_revoke');
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type IN ('ticket_discount', 'ticket_discount_revoke');
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
-- 打折类记录引用的授权凭据要留着（外键）；只删没被用掉的新用途凭据
ALTER TABLE auth_grants DISABLE TRIGGER auth_grants_guard;
DELETE FROM auth_grants g WHERE g.purpose = 'ticket_line_discount'
  AND NOT EXISTS (SELECT 1 FROM visit_ticket_adjustments a WHERE a.grant_id = g.id)
  AND NOT EXISTS (SELECT 1 FROM bill_line_discounts d WHERE d.grant_id = g.id);
ALTER TABLE auth_grants ENABLE TRIGGER auth_grants_guard;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ANY (ARRAY[''ticket_discount''::text, ''ticket_discount_revoke''::text]))', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
  -- 用过的新用途凭据还在时约束保留这一种用途（不 VALIDATE 的放宽，不影响 8.3.31 运行）
  IF NOT EXISTS (SELECT 1 FROM auth_grants WHERE purpose = 'ticket_line_discount') THEN
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'auth_grants'::regclass AND conname = 'auth_grants_purpose_check';
    IF expression IS NOT NULL THEN
      ALTER TABLE auth_grants DROP CONSTRAINT auth_grants_purpose_check;
      EXECUTE format('ALTER TABLE auth_grants ADD CONSTRAINT auth_grants_purpose_check CHECK (%s)', replace(expression, ' OR (purpose = ''ticket_line_discount''::text)', ''));
    END IF;
  END IF;
END $$;
DELETE FROM schema_migrations WHERE version IN ('810_ticket_line_discount.sql', '811_ticket_line_discount_validate.sql');
COMMIT;
