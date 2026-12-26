-- 回滚 1111_dept_count_assets_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1110。
DELETE FROM schema_migrations WHERE version = '1111_dept_count_assets_validate.sql';
