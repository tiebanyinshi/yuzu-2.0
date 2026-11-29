-- 回滚 771_po_reject_followups.sql（8.2.32 采购链路第二批：拒收后处理）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：拒收的后续处理记录（要求补发 / 按实收关闭）与关闭原因类别；采购单、收货单本身不动，关了的单照旧是关闭（原因文字还在）。
BEGIN;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type = 'po_reject_followup';
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type = 'po_reject_followup';
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
ALTER TABLE approval_logs DISABLE TRIGGER approval_logs_append_only;
DELETE FROM approval_logs WHERE action = 'reissue_request';
ALTER TABLE approval_logs ENABLE TRIGGER approval_logs_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ''po_reject_followup''::text)', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'approval_logs'::regclass AND conname = 'approval_logs_action_check';
  IF expression IS NOT NULL THEN
    expression := replace(expression, ' OR (action = ''reissue_request''::text)', '');
    ALTER TABLE approval_logs DROP CONSTRAINT approval_logs_action_check;
    EXECUTE format('ALTER TABLE approval_logs ADD CONSTRAINT approval_logs_action_check CHECK (%s)', expression);
  END IF;
END $$;
ALTER TABLE purchase_orders DROP CONSTRAINT purchase_orders_close_kind_check;
ALTER TABLE purchase_orders DROP COLUMN close_kind;
DROP TABLE po_line_reject_followups;
DROP FUNCTION yuzu_po_line_reject_followups_guard();
DELETE FROM schema_migrations WHERE version = '771_po_reject_followups.sql';
COMMIT;
