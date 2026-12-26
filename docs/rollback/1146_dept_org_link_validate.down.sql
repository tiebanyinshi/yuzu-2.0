-- 回滚 1146_dept_org_link_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1145。
BEGIN;
DELETE FROM schema_migrations WHERE version = '1146_dept_org_link_validate.sql';
COMMIT;
