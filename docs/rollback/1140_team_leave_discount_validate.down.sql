-- 回滚 1140_team_leave_discount_validate.sql：只校验过约束，没有要撤的东西，删掉登记就行。先回滚它，再回滚 1139。
BEGIN;
DELETE FROM schema_migrations WHERE version = '1140_team_leave_discount_validate.sql';
COMMIT;
