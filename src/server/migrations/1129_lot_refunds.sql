-- 储值按每笔充值分开退（docs/WALLET_LOTS.md 第 5 节，店主 2026-12-22 至 12-25，CZT3–CZT6、CZT9）：
--   ① member_refunds：退法、原因归客人还是门店、原因选项、转收入的本金、其中扣回的折扣。principal 仍是退给客人的钱，bonus 仍是作废的赠金；
--   ② member_refund_lines：来源加「carry 更早的余额」（分批前算不到哪一笔的），指到那一批储值；
--   ③ ledger_entries：加流水类型 refund_settle「退款结清转收入」，只减本金，与同一张退储值单的 refund 各一条。
-- 约束照当时的表达式追加（读出来再 OR），不照旧名单重建；先 NOT VALID，1130 再校验、换唯一索引。重复执行不报错。
-- 风险已知：只加可空或带常量默认值的列（不重写表）、放宽三条 CHECK；已有的行都满足新约束，不改已有数据。
-- 回滚：先 docs/rollback/1130_lot_refunds_validate.down.sql，再 docs/rollback/1129_lot_refunds.down.sql。

ALTER TABLE member_refunds
  ADD COLUMN IF NOT EXISTS mode text,
  ADD COLUMN IF NOT EXISTS reason_kind text,
  ADD COLUMN IF NOT EXISTS reason_name text,
  ADD COLUMN IF NOT EXISTS converted bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS clawback bigint NOT NULL DEFAULT 0;
ALTER TABLE member_refunds DROP CONSTRAINT IF EXISTS member_refunds_lots_chk;
ALTER TABLE member_refunds ADD CONSTRAINT member_refunds_lots_chk CHECK (
  (mode IS NULL AND reason_kind IS NULL AND reason_name IS NULL AND converted = 0 AND clawback = 0)
  OR (mode IS NOT NULL AND mode IN ('latest', 'all') AND reason_kind IS NOT NULL AND reason_kind IN ('customer', 'store') AND reason_name IS NOT NULL
      AND clawback >= 0 AND converted >= clawback)
) NOT VALID;
COMMENT ON COLUMN member_refunds.mode IS '按每笔充值退的退法：latest 退最近一笔 / all 全部结清；空 = 启用以前按比例扣回赠金的老办法';
COMMENT ON COLUMN member_refunds.reason_kind IS '原因归谁：customer 客人 / store 门店；空 = 老办法';
COMMENT ON COLUMN member_refunds.reason_name IS '选的退款原因（退款设置里的选项）；空 = 老办法';
COMMENT ON COLUMN member_refunds.converted IS '转收入的本金（分）：这几批退完以后剩下、不退给客人的，含扣回的折扣';
COMMENT ON COLUMN member_refunds.clawback IS '转收入里扣回的已享受折扣（分）';

ALTER TABLE member_refund_lines ADD COLUMN IF NOT EXISTS wallet_lot_id bigint;
ALTER TABLE member_refund_lines DROP CONSTRAINT IF EXISTS member_refund_lines_wallet_lot_id_fkey;
ALTER TABLE member_refund_lines ADD CONSTRAINT member_refund_lines_wallet_lot_id_fkey FOREIGN KEY (wallet_lot_id) REFERENCES wallet_lots (id) NOT VALID;
ALTER TABLE member_refund_lines DROP CONSTRAINT IF EXISTS member_refund_lines_carry_chk;
ALTER TABLE member_refund_lines ADD CONSTRAINT member_refund_lines_carry_chk CHECK ((source = 'carry') = (wallet_lot_id IS NOT NULL)) NOT VALID;
COMMENT ON COLUMN member_refund_lines.wallet_lot_id IS '来源是「更早的余额」（carry）时，退的是哪一批储值；别的来源为空';

DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint
  WHERE conrelid = 'member_refund_lines'::regclass AND conname = 'member_refund_lines_source_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原约束 member_refund_lines_source_check 不存在'; END IF;
  IF position('carry' IN expression) = 0 THEN
    ALTER TABLE member_refund_lines DROP CONSTRAINT member_refund_lines_source_check;
    EXECUTE format('ALTER TABLE member_refund_lines ADD CONSTRAINT member_refund_lines_source_check CHECK ((%s) OR source = ''carry'') NOT VALID', expression);
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint
  WHERE conrelid = 'ledger_entries'::regclass AND conname = 'ledger_entries_entry_type_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原约束 ledger_entries_entry_type_check 不存在'; END IF;
  IF position('refund_settle' IN expression) = 0 THEN
    ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_entry_type_check;
    EXECUTE format('ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_entry_type_check CHECK ((%s) OR entry_type = ''refund_settle'') NOT VALID', expression);
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint
  WHERE conrelid = 'ledger_entries'::regclass AND conname = 'ledger_entries_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原约束 ledger_entries_check 不存在'; END IF;
  IF position('refund_settle' IN expression) = 0 THEN
    ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_check;
    EXECUTE format('ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_check CHECK ((%s) OR (entry_type = ''refund_settle'' AND member_refund_id IS NOT NULL
      AND num_nonnulls(recharge_id, consumption_id, reversal_id, expiry_id, opening_id, member_merge_id) = 0
      AND principal_delta < 0 AND bonus_delta = 0 AND operator_id IS NOT NULL)) NOT VALID', expression);
  END IF;
END $$;
