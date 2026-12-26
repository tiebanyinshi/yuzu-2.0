-- 回滚 1138_team_leave_tenders_validate.sql：VALIDATE 不用撤，删掉它建的索引与登记（1137 的回滚会把约束连列一起删掉）。先回滚它，再回滚 1137。
BEGIN;
DROP INDEX IF EXISTS tag_deposits_ar_account_idx;
DELETE FROM schema_migrations WHERE version = '1138_team_leave_tenders_validate.sql';
COMMIT;
