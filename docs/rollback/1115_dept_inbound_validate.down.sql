-- 回滚 1115_dept_inbound_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1114。
DELETE FROM schema_migrations WHERE version = '1115_dept_inbound_validate.sql';
