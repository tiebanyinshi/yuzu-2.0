-- 回滚 931_pay_refund_offline_method.sql（收银台改版 CX56）。先停服务、先备份；先执行 932 的回滚。
-- 线下已退用现金退的那几笔会从交班的应有现金里消失（旧版本不认），回滚前先记下：
--   SELECT id, amount_cents, offline_shift_id FROM pay_refunds WHERE offline_method = 'cash';
CREATE OR REPLACE FUNCTION yuzu_pay_refund_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION '原路退款记录不能删除' USING ERRCODE = 'P0001'; END IF;
  IF (NEW.tx_id, NEW.out_refund_no, NEW.amount_cents, NEW.reason, NEW.refund_id, NEW.client_key, NEW.staff_id, NEW.created_at)
       IS DISTINCT FROM (OLD.tx_id, OLD.out_refund_no, OLD.amount_cents, OLD.reason, OLD.refund_id, OLD.client_key, OLD.staff_id, OLD.created_at) THEN
    RAISE EXCEPTION '原路退款的单号、金额、原因不能改' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('done', 'failed'))
       OR (OLD.status = 'failed' AND NEW.status IN ('pending', 'offline'))) THEN
    RAISE EXCEPTION '原路退款的状态不能这样改（%→%）', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP INDEX IF EXISTS pay_refunds_offline_shift_idx;
ALTER TABLE pay_refunds DROP CONSTRAINT IF EXISTS pay_refunds_offline_shift_fk, DROP CONSTRAINT IF EXISTS pay_refunds_offline_shift_check,
  DROP CONSTRAINT IF EXISTS pay_refunds_offline_method_check, DROP COLUMN IF EXISTS offline_shift_id, DROP COLUMN IF EXISTS offline_method;
DELETE FROM schema_migrations WHERE version = '931_pay_refund_offline_method.sql';
