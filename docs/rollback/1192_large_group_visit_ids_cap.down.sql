-- 回滚 1192_large_group_visit_ids_cap.sql（先执行 1193_large_group_visit_ids_cap_validate.down.sql）。
-- 若库里尚未产生超过 30 张手牌的整单调整或扫码/POS 绑定记录，将两条 CHECK 约束收紧回 30；若已有 > 30 张的真实记录，保留 500 约束以免破坏已有数据。
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM visit_bill_adjustments WHERE cardinality(visit_ids) > 30) THEN
    ALTER TABLE visit_bill_adjustments DROP CONSTRAINT IF EXISTS visit_bill_adjustments_visit_ids_check;
    ALTER TABLE visit_bill_adjustments ADD CONSTRAINT visit_bill_adjustments_check CHECK (cardinality(visit_ids) BETWEEN 1 AND 30 AND visit_ids[1] = visit_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pay_transactions WHERE visit_ids IS NOT NULL AND cardinality(visit_ids) > 30) THEN
    ALTER TABLE pay_transactions DROP CONSTRAINT IF EXISTS pay_transactions_scope_check;
    ALTER TABLE pay_transactions ADD CONSTRAINT pay_transactions_scope_check CHECK (
      (visit_ids IS NULL OR cardinality(visit_ids) BETWEEN 1 AND 30)
      AND (table_session_ids IS NULL OR cardinality(table_session_ids) BETWEEN 1 AND 10)
      AND (visit_ids IS NULL OR table_session_ids IS NULL)
      AND ((visit_ids IS NULL AND table_session_ids IS NULL) OR purpose = 'checkout')
    );
  END IF;
END $$;
DELETE FROM schema_migrations WHERE version IN ('1193_large_group_visit_ids_cap_validate.sql', '1192_large_group_visit_ids_cap.sql');
COMMIT;
