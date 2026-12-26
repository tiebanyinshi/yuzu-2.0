-- yuzu:no-transaction
-- 接 1127：约束单独 VALIDATE，再建赠金批次外键与「还没分批的会员」的索引（这两张表收银时一直在写，用 CONCURRENTLY）。
-- 重复执行不报错、不多改。
-- 风险已知：只校验约束、建索引，不改数据；已有的行新列都是空，VALIDATE 不会失败。
-- 回滚：docs/rollback/1128_wallet_lots_validate.down.sql。
ALTER TABLE bonus_lots VALIDATE CONSTRAINT bonus_lots_wallet_lot_id_fkey;
ALTER TABLE consumptions VALIDATE CONSTRAINT consumptions_discount_saved_chk;
CREATE INDEX CONCURRENTLY IF NOT EXISTS bonus_lots_wallet_lot_idx ON bonus_lots (wallet_lot_id) WHERE wallet_lot_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS members_wallet_lots_pending_idx ON members (id) WHERE wallet_lots_at IS NULL;
