-- 回滚 832_material_import_replace.sql（8.3.60 物料导入「全部覆盖」；先执行 833_material_import_replace_validate.down.sql）。
-- 先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：「全部覆盖」那几次的导入记录（物料本身留着：建的物料只去掉「哪一次导入建的」标记，停用、改过的物料保持现状，要用的在档案里启用）。
-- 导入记录只追加，删之前先停触发器。
BEGIN;
-- 删除导入记录后还要变更表上的触发器。在本次回退事务里即时核对物料外键。
SET CONSTRAINTS materials_import_id_fkey IMMEDIATE;
UPDATE materials SET import_id = NULL WHERE import_id IN (SELECT id FROM erp_imports WHERE kind = 'materials_replace');
ALTER TABLE erp_imports DISABLE TRIGGER erp_imports_append_only;
DELETE FROM erp_imports WHERE kind = 'materials_replace';
ALTER TABLE erp_imports ENABLE TRIGGER erp_imports_append_only;
DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'erp_imports'::regclass AND conname = 'erp_imports_kind_check';
  IF expression IS NOT NULL THEN
    expression := replace(expression, ' OR (kind = ''materials_replace''::text)', '');
    expression := replace(expression, ' OR (kind = ANY (ARRAY[''materials_replace''::text]))', '');
    ALTER TABLE erp_imports DROP CONSTRAINT erp_imports_kind_check;
    EXECUTE format('ALTER TABLE erp_imports ADD CONSTRAINT erp_imports_kind_check CHECK (%s)', expression);
  END IF;
END $$;
DELETE FROM schema_migrations WHERE version IN ('832_material_import_replace.sql', '833_material_import_replace_validate.sql');
COMMIT;
