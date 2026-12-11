-- 回滚 666_material_import_repeat.sql：去掉导入记录的「第几次重写」，唯一约束换回 (kind, file_sha256)。
-- 已经重写过的（repeat_no > 0）在一个文件只写一次的旧约束下放不下：回滚前先确认没有这样的记录（SELECT count(*) FROM erp_imports WHERE repeat_no > 0），
-- 有的话不能回滚这一份（导入记录只追加、不能删），只回滚应用、留着这一列（新列有默认值，旧版本的代码照样能写）。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM erp_imports WHERE repeat_no > 0) THEN
    RAISE EXCEPTION '已有同一个文件重写的导入记录，不能回滚 666（只回滚应用即可，这一列留着不影响旧版本）';
  END IF;
END $$;
ALTER TABLE erp_imports ADD CONSTRAINT erp_imports_kind_file_sha256_key UNIQUE (kind, file_sha256);
ALTER TABLE erp_imports DROP CONSTRAINT IF EXISTS erp_imports_kind_file_sha256_repeat_key;
ALTER TABLE erp_imports DROP CONSTRAINT IF EXISTS erp_imports_repeat_no_check;
ALTER TABLE erp_imports DROP COLUMN repeat_no;
DELETE FROM schema_migrations WHERE version = '666_material_import_repeat.sql';
