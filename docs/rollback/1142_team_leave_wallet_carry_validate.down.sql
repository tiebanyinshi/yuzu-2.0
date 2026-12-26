-- 回滚 1142_team_leave_wallet_carry_validate.sql：VALIDATE 不用撤，只删登记（约束由 1141 的回滚换回去）。先回滚它，再回滚 1141。
BEGIN;
DELETE FROM schema_migrations WHERE version = '1142_team_leave_wallet_carry_validate.sql';
COMMIT;
