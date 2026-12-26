-- 回滚 1098_dept_assets_base_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1097。
DELETE FROM schema_migrations WHERE version = '1098_dept_assets_base_validate.sql';
