-- yuzu:no-transaction
-- 接 876（团队套餐第二期：结账按成交价收）：单独校验两条约束（不在事务里跑：876 先提交；876 只放宽了约束，已有的行都满足，校验不会失败）。
-- 已做过的再跑一遍什么也不做。风险已知：只校验约束，不改数据。回滚：docs/rollback/877_group_deal_checkout_validate.down.sql。
ALTER TABLE bill_lines VALIDATE CONSTRAINT bill_lines_charge_kind_check;
ALTER TABLE bill_line_discounts VALIDATE CONSTRAINT bill_line_discounts_rule_check;
