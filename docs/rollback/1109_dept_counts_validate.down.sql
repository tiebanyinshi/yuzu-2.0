-- 回滚 1109_dept_counts_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1108。
DELETE FROM schema_migrations WHERE version = '1109_dept_counts_validate.sql';
