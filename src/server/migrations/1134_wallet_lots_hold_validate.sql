-- yuzu:no-transaction
-- 1133_wallet_lots_hold.sql 的外键校验。
-- 风险已知：VALIDATE 只取 SHARE UPDATE EXCLUSIVE 锁，不挡读写；这一列都是空的。
-- 回滚：docs/rollback/1134_wallet_lots_hold_validate.down.sql。
ALTER TABLE wallet_lots VALIDATE CONSTRAINT wallet_lots_hold_request_id_fkey;
