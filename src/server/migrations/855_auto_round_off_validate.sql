-- yuzu:no-transaction
-- 接 854：单独 VALIDATE 854 放宽后的自动折扣规则约束（854 那一批先提交、放掉强锁；校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验，不改数据。回滚：docs/rollback/855_auto_round_off_validate.down.sql。
ALTER TABLE bill_line_discounts VALIDATE CONSTRAINT bill_line_discounts_rule_check;
