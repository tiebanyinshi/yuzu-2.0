-- yuzu:no-transaction
-- 收银台大团能力对齐 500 人接 1192：无事务校验放宽后的两条 visit_ids 数组长度 CHECK 约束。
-- 风险已知：只校验约束，不改数据。回滚：docs/rollback/1193_large_group_visit_ids_cap_validate.down.sql。
ALTER TABLE visit_bill_adjustments VALIDATE CONSTRAINT visit_bill_adjustments_visit_ids_check;
ALTER TABLE pay_transactions VALIDATE CONSTRAINT pay_transactions_scope_check;
