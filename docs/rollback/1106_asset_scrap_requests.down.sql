-- 回滚 1106_asset_scrap_requests.sql（设备报损申请，docs/DEPT_ASSETS.md 第 4 节）。先停服务、先备份；先回滚 1107；只在回到这一版以前的版本时执行。
-- 会丢掉：设备报损申请、照片的关联、它们的审批单与审批记录，部门换保管人与位置的操作编号。已经批准、变成报废的卡片照旧是报废，变动记录留着。
BEGIN;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type = 'dept_asset';
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type = 'dept_asset';
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression
      FROM pg_constraint
     WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ''dept_asset''::text)', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
ALTER TABLE approval_actions DISABLE TRIGGER approval_actions_append_only;
DELETE FROM approval_actions WHERE request_id IN (SELECT id FROM approval_requests WHERE doc_kind = 'asset_scrap');
ALTER TABLE approval_actions ENABLE TRIGGER approval_actions_append_only;
DELETE FROM approval_requests WHERE doc_kind = 'asset_scrap';
DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint
   WHERE conrelid = 'approval_requests'::regclass AND conname = 'approval_requests_doc_kind_check';
  expression := replace(expression, ' OR (doc_kind = ''asset_scrap''::text)', '');
  ALTER TABLE approval_requests DROP CONSTRAINT approval_requests_doc_kind_check;
  EXECUTE format('ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_doc_kind_check CHECK (%s)', expression);
END $$;
DROP TABLE asset_scrap_photos;
DROP TABLE asset_scrap_requests;
DELETE FROM schema_migrations WHERE version = '1106_asset_scrap_requests.sql';
COMMIT;
