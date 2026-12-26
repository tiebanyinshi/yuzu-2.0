-- 回滚 1129_lot_refunds.sql：删掉按每笔充值退的几列，三条约束去掉追加的那一段。
-- 已经按新规则退过时中止、什么都不改：转收入的钱只记在这几列与 refund_settle 流水里，删了账就不平。没按新规则退过的可以直接回滚。
BEGIN;
DO $$
DECLARE expression text; tail text;
BEGIN
  IF EXISTS (SELECT 1 FROM member_refunds WHERE mode IS NOT NULL) OR EXISTS (SELECT 1 FROM ledger_entries WHERE entry_type = 'refund_settle')
     OR EXISTS (SELECT 1 FROM member_refund_lines WHERE source = 'carry') THEN
    RAISE EXCEPTION '已经按每笔充值退过储值，不能直接回滚：请先导出 member_refunds、member_refund_lines、ledger_entries 留底，再由开发核对怎么处理';
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'member_refund_lines'::regclass AND conname = 'member_refund_lines_source_check';
  tail := ' OR (source = ''carry''::text)';
  IF expression IS NULL OR position(tail IN expression) = 0 THEN RAISE EXCEPTION '约束里找不到 1129 追加的 carry，请手动核对 member_refund_lines_source_check'; END IF;
  ALTER TABLE member_refund_lines DROP CONSTRAINT member_refund_lines_source_check;
  EXECUTE format('ALTER TABLE member_refund_lines ADD CONSTRAINT member_refund_lines_source_check CHECK (%s)', replace(expression, tail, ''));

  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'ledger_entries'::regclass AND conname = 'ledger_entries_entry_type_check';
  tail := ' OR (entry_type = ''refund_settle''::text)';
  IF expression IS NULL OR position(tail IN expression) = 0 THEN RAISE EXCEPTION '约束里找不到 1129 追加的 refund_settle，请手动核对 ledger_entries_entry_type_check'; END IF;
  ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_entry_type_check;
  EXECUTE format('ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_entry_type_check CHECK (%s)', replace(expression, tail, ''));

  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'ledger_entries'::regclass AND conname = 'ledger_entries_check';
  tail := substring(expression FROM ' OR \(\(entry_type = ''refund_settle''::text\)[^\n]*?\(operator_id IS NOT NULL\)\)');
  IF tail IS NULL THEN RAISE EXCEPTION '约束里找不到 1129 追加的 refund_settle，请手动核对 ledger_entries_check'; END IF;
  ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_check;
  EXECUTE format('ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_check CHECK (%s)', replace(expression, tail, ''));
END $$;
ALTER TABLE member_refund_lines DROP CONSTRAINT IF EXISTS member_refund_lines_carry_chk;
ALTER TABLE member_refund_lines DROP CONSTRAINT IF EXISTS member_refund_lines_wallet_lot_id_fkey;
ALTER TABLE member_refund_lines DROP COLUMN IF EXISTS wallet_lot_id;
ALTER TABLE member_refunds DROP CONSTRAINT IF EXISTS member_refunds_lots_chk;
ALTER TABLE member_refunds DROP COLUMN IF EXISTS mode, DROP COLUMN IF EXISTS reason_kind, DROP COLUMN IF EXISTS reason_name, DROP COLUMN IF EXISTS converted, DROP COLUMN IF EXISTS clawback;
DELETE FROM settings WHERE key = 'wallet_refund_policy';
DELETE FROM schema_migrations WHERE version = '1129_lot_refunds.sql';
COMMIT;
