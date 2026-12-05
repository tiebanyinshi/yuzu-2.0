-- 回滚 833_material_import_replace_validate.sql（8.3.60）：只是校验约束，没有要撤的数据；先回滚它，再回滚 832。
DELETE FROM schema_migrations WHERE version = '833_material_import_replace_validate.sql';
