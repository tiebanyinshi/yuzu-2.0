-- 回滚 1100_dept_assets_category_perms_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1099。
DELETE FROM schema_migrations WHERE version = '1100_dept_assets_category_perms_validate.sql';
