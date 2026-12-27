-- 回滚 1163_material_import_undo_validate.sql：校验没有要还原的结构，只去掉执行记录；接着执行 1162_material_import_undo.down.sql。
BEGIN;
DELETE FROM schema_migrations WHERE version = '1163_material_import_undo_validate.sql';
COMMIT;
