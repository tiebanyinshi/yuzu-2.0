-- 回滚 1128_wallet_lots_validate.sql：VALIDATE 不用撤，删掉它建的索引与登记。先回滚它，再回滚 1127。
BEGIN;
DROP INDEX IF EXISTS bonus_lots_wallet_lot_idx;
DROP INDEX IF EXISTS members_wallet_lots_pending_idx;
DELETE FROM schema_migrations WHERE version = '1128_wallet_lots_validate.sql';
COMMIT;
