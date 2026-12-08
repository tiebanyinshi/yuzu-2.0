-- 校验 933 加的扫码收款范围约束与授权用途约束（收银台改版 CX54）。已有的交易两列都空，都成立。
-- 风险已知：只校验，不改数据。回滚：docs/rollback/934_pay_tx_scope_validate.down.sql。
ALTER TABLE pay_transactions VALIDATE CONSTRAINT pay_transactions_scope_check;
ALTER TABLE auth_grants VALIDATE CONSTRAINT auth_grants_purpose_check;
