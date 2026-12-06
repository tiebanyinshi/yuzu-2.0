-- yuzu:no-transaction
-- 1205-00 接 852：单独 VALIDATE 852 在票种上加的三条约束（852 那一批先提交、放掉强锁；校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验，不改数据。回滚：docs/rollback/853_ticket_meal_rules_validate.down.sql。
ALTER TABLE ticket_types VALIDATE CONSTRAINT ticket_types_meal_periods_check;
ALTER TABLE ticket_types VALIDATE CONSTRAINT ticket_types_meal_prices_check;
ALTER TABLE ticket_types VALIDATE CONSTRAINT ticket_types_window_check;
