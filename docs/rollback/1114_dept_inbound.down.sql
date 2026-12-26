-- 回滚 1114_dept_inbound.sql（部门入库登记，docs/DEPT_ASSETS.md 第 6.2 节）。先停服务、先备份；先回滚 1115；只在回到这一版以前的版本时执行。
-- 会丢掉：部门的登记、照片的挂接。已经签字入账的收货单、库存、照片附件都留着，结存和应付不变；自己买的那几张没有供应商，
-- 「收货单要有供应商或采购单」的约束按 NOT VALID 加回：以前的行不核对，新登记的照旧要有。这几张单回滚后不能再冲销。
BEGIN;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type = 'dept_inbound';
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type = 'dept_inbound';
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
      expression := replace(expression, ' OR (op_type = ''dept_inbound''::text)', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'inv_docs'::regclass AND conname = 'inv_docs_check';
  -- 去掉 1114 OR 上的那一段（最后一个「OR ((dept_inbound_id IS NOT NULL」起），留下原来的
  expression := regexp_replace(expression, ' OR \(\(dept_inbound_id IS NOT NULL\).*$', ')');
  ALTER TABLE inv_docs DROP CONSTRAINT inv_docs_check;
  EXECUTE format('ALTER TABLE inv_docs ADD CONSTRAINT inv_docs_check CHECK (%s) NOT VALID', expression);
END $$;
ALTER TABLE inv_docs DROP CONSTRAINT inv_docs_dept_inbound_kind_check;
ALTER TABLE inv_docs DROP COLUMN dept_inbound_id;
DROP TABLE dept_inbound_photos;
DROP TABLE dept_inbound_lines;
DROP TABLE dept_inbounds;
DROP FUNCTION yuzu_dept_inbound_guard();
DELETE FROM schema_migrations WHERE version = '1114_dept_inbound.sql';
COMMIT;
