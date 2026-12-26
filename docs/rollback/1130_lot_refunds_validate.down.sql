-- 回滚 1130_lot_refunds_validate.sql：余额流水的唯一索引换回「一张退储值单一条」。已经有转收入的流水时建不回去，中止。先回滚它，再回滚 1129。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM ledger_entries WHERE entry_type = 'refund_settle') THEN
    RAISE EXCEPTION '已经有「退款结清转收入」的流水，不能直接回滚：请先导出留底，再由开发核对怎么处理';
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS ledger_entries_member_refund_uq ON ledger_entries (member_refund_id) WHERE member_refund_id IS NOT NULL;
DROP INDEX IF EXISTS ledger_entries_member_refund_type_uq;
DROP INDEX IF EXISTS member_refund_lines_wallet_lot_idx;
DELETE FROM schema_migrations WHERE version = '1130_lot_refunds_validate.sql';
COMMIT;
