-- yuzu:no-transaction
-- 接 1129：约束单独 VALIDATE；余额流水上「一张退储值单一条流水」的唯一索引换成「一张退储值单每种流水一条」（退款、转收入各一条），
-- 先建新的再删旧的；建「更早的余额」外键的索引。重复执行不报错、不多改。
-- 风险已知：只校验约束、换索引，不改数据；三条约束只放宽、新列都是空或 0，VALIDATE 不会失败；新唯一索引比旧的宽，已有数据一定满足。
-- 回滚：docs/rollback/1130_lot_refunds_validate.down.sql。
ALTER TABLE member_refunds VALIDATE CONSTRAINT member_refunds_lots_chk;
ALTER TABLE member_refund_lines VALIDATE CONSTRAINT member_refund_lines_wallet_lot_id_fkey;
ALTER TABLE member_refund_lines VALIDATE CONSTRAINT member_refund_lines_carry_chk;
ALTER TABLE member_refund_lines VALIDATE CONSTRAINT member_refund_lines_source_check;
ALTER TABLE ledger_entries VALIDATE CONSTRAINT ledger_entries_entry_type_check;
ALTER TABLE ledger_entries VALIDATE CONSTRAINT ledger_entries_check;
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ledger_entries_member_refund_type_uq ON ledger_entries (member_refund_id, entry_type) WHERE member_refund_id IS NOT NULL;
DROP INDEX CONCURRENTLY IF EXISTS ledger_entries_member_refund_uq;
CREATE INDEX CONCURRENTLY IF NOT EXISTS member_refund_lines_wallet_lot_idx ON member_refund_lines (wallet_lot_id) WHERE wallet_lot_id IS NOT NULL;
