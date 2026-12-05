-- 回滚 828_cashier_schema_gaps.sql（8.3.80 收银台库结构补漏；先执行 829_cashier_schema_gaps_validate.down.sql，单独执行这一份也一并撤掉 829）。
-- 去掉改票种记录的票价约束、清掉补的 10 条列注释（回到 828 之前没有注释的样子）。只动结构，不动数据。
BEGIN;
ALTER TABLE visit_ticket_changes DROP CONSTRAINT IF EXISTS visit_ticket_changes_prices_check;
COMMENT ON COLUMN bill_lines.unit_price IS NULL;
COMMENT ON COLUMN bill_lines.amount IS NULL;
COMMENT ON COLUMN checkout_bills.ticket_amount IS NULL;
COMMENT ON COLUMN checkout_items.amount IS NULL;
COMMENT ON COLUMN checkout_payments.amount IS NULL;
COMMENT ON COLUMN checkouts.paid_amount IS NULL;
COMMENT ON COLUMN visits.ticket_price_12h IS NULL;
COMMENT ON COLUMN visits.ticket_price_24h IS NULL;
COMMENT ON COLUMN visit_ticket_changes.price_12h IS NULL;
COMMENT ON COLUMN visit_ticket_changes.price_24h IS NULL;
DELETE FROM schema_migrations WHERE version IN ('828_cashier_schema_gaps.sql', '829_cashier_schema_gaps_validate.sql');
COMMIT;
