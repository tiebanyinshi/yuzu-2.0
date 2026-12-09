-- 回滚 935_stay_prepay.sql（收银台改版 ⑤a 买单不离场按手牌；先执行 936_stay_prepay_validate.down.sql）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：预付是哪笔扫码的钱、在哪张结账单里一起收的（预付本身留着，结账照旧抵扣；之后多出的、单独退的不再自动原路退回，要手工退）。
-- 授权用途约束：这三种用途（prepay_refund、member_attach、member_detach）还没被用过时收紧回去（照 933 的写法）；用过的授权记录留着，约束也就不收紧。
BEGIN;
DROP INDEX IF EXISTS tag_deposits_paid_in_checkout_idx;
DROP INDEX IF EXISTS tag_deposits_pay_tx_idx;
CREATE OR REPLACE FUNCTION yuzu_tag_deposit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '押金记录禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'held' AND NEW.status = 'refunded'
     AND (NEW.id, NEW.store_id, NEW.deposit_no, NEW.visit_id, NEW.method, NEW.amount, NEW.member_id, NEW.consumption_id, NEW.reason, NEW.ref,
          NEW.client_key, NEW.shift_id, NEW.business_date, NEW.staff_id, NEW.created_at, NEW.kind, NEW.payer_note)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.store_id, OLD.deposit_no, OLD.visit_id, OLD.method, OLD.amount, OLD.member_id, OLD.consumption_id, OLD.reason, OLD.ref,
          OLD.client_key, OLD.shift_id, OLD.business_date, OLD.staff_id, OLD.created_at, OLD.kind, OLD.payer_note) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '押金只能从押着改成已退，不能修改' USING ERRCODE = 'P0001';
END $$;
ALTER TABLE tag_deposits DROP CONSTRAINT IF EXISTS tag_deposits_pay_tx_chk;
ALTER TABLE tag_deposits DROP CONSTRAINT IF EXISTS tag_deposits_paid_in_checkout_id_fkey;
ALTER TABLE tag_deposits DROP CONSTRAINT IF EXISTS tag_deposits_pay_tx_id_fkey;
ALTER TABLE tag_deposits DROP COLUMN IF EXISTS paid_in_checkout_id;
ALTER TABLE tag_deposits DROP COLUMN IF EXISTS pay_tx_id;
DO $$
DECLARE
  expression text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth_grants WHERE purpose IN ('prepay_refund', 'member_attach', 'member_detach')) THEN
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'auth_grants'::regclass AND conname = 'auth_grants_purpose_check';
    ALTER TABLE auth_grants DROP CONSTRAINT auth_grants_purpose_check;
    EXECUTE format('ALTER TABLE auth_grants ADD CONSTRAINT auth_grants_purpose_check CHECK (%s)',
      replace(expression, ' OR (purpose = ANY (ARRAY[''prepay_refund''::text, ''member_attach''::text, ''member_detach''::text]))', ''));
  END IF;
END $$;
DELETE FROM schema_migrations WHERE version IN ('936_stay_prepay_validate.sql', '935_stay_prepay.sql');
COMMIT;
