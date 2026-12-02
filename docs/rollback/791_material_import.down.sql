-- 回滚 791_material_import.sql（8.3.14 物料批量导入）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 导入建的物料留着（只去掉「哪一次导入建的」标记）；物料导入的记录要先删掉才能收紧 kind 的约束（导入记录只追加，先停触发器）。
BEGIN;
ALTER TABLE materials DROP COLUMN IF EXISTS import_id;
ALTER TABLE erp_imports DISABLE TRIGGER erp_imports_append_only;
DELETE FROM erp_imports WHERE kind = 'materials';
ALTER TABLE erp_imports ENABLE TRIGGER erp_imports_append_only;
ALTER TABLE erp_imports DROP COLUMN IF EXISTS result;
ALTER TABLE erp_imports DROP CONSTRAINT IF EXISTS erp_imports_kind_check;
ALTER TABLE erp_imports ADD CONSTRAINT erp_imports_kind_check CHECK (kind IN ('suppliers', 'opening_payables'));
DELETE FROM schema_migrations WHERE version = '791_material_import.sql';
COMMIT;
