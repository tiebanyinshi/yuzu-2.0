-- 回滚 667_material_import_repeat_validate.sql：校验过的 CHECK 不用撤（666 的回滚连约束一起去掉），只去掉记录。
DELETE FROM schema_migrations WHERE version = '667_material_import_repeat_validate.sql';
