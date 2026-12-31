-- 收银台大团能力对齐发卡台 500 人（店主 2026-12-31）：
-- 发卡台单次接待上限已放开至 MAX_CHECKIN_GUESTS（500），但以下两张表的 CHECK 约束仍把 visit_ids 数组长度限制在 30 以内，
-- 导致超过 30 人的同行大团记 F4 整单调整（visit_bill_adjustments）或扫码/POS 收款绑定手牌（pay_transactions）在数据库层报 422。
-- 放宽两条 CHECK 约束上限至 500（先 NOT VALID，1193 无事务 VALIDATE）；不改任何已有行，完全向下兼容。
-- 风险已知：仅放宽已有 CHECK 约束的数组长度上限（30 → 500），不删列、不改类型、不改旧数据。
-- 回滚：先 docs/rollback/1193_large_group_visit_ids_cap_validate.down.sql，再 docs/rollback/1192_large_group_visit_ids_cap.down.sql。

DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'visit_bill_adjustments'::regclass
       AND contype = 'c'
       AND pg_get_expr(conbin, conrelid) LIKE '%visit_ids%'
  LOOP
    EXECUTE format('ALTER TABLE visit_bill_adjustments DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE visit_bill_adjustments
  ADD CONSTRAINT visit_bill_adjustments_visit_ids_check
  CHECK (cardinality(visit_ids) BETWEEN 1 AND 500 AND visit_ids[1] = visit_id) NOT VALID;

ALTER TABLE pay_transactions DROP CONSTRAINT IF EXISTS pay_transactions_scope_check;
ALTER TABLE pay_transactions
  ADD CONSTRAINT pay_transactions_scope_check
  CHECK (
    (visit_ids IS NULL OR cardinality(visit_ids) BETWEEN 1 AND 500)
    AND (table_session_ids IS NULL OR cardinality(table_session_ids) BETWEEN 1 AND 10)
    AND (visit_ids IS NULL OR table_session_ids IS NULL)
    AND ((visit_ids IS NULL AND table_session_ids IS NULL) OR purpose = 'checkout')
  ) NOT VALID;
