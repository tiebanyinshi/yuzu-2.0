-- 回滚 1133_wallet_lots_hold.sql：只撤外键，哪一批锁着照旧留在 wallet_lots。先停服务、先备份；先回滚 1134。
BEGIN;
ALTER TABLE wallet_lots DROP CONSTRAINT wallet_lots_hold_request_id_fkey;
DELETE FROM schema_migrations WHERE version = '1133_wallet_lots_hold.sql';
COMMIT;
