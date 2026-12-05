-- yuzu:no-transaction
-- 8.3.79 接 828：改票种记录两档票价 >= 0 的约束单独 VALIDATE（票价来自票种表，票种表本身就要求 >= 0，已有的行都满足；校验只拿 SHARE UPDATE EXCLUSIVE）。
-- 已做过的再跑一遍什么也不做。风险已知：只校验约束，不改数据。回滚：docs/rollback/829_cashier_schema_gaps_validate.down.sql。
ALTER TABLE visit_ticket_changes VALIDATE CONSTRAINT visit_ticket_changes_prices_check;
