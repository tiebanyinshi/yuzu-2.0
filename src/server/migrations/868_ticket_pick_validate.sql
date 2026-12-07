-- yuzu:no-transaction
-- 《1206 需求》第四批接 867：进餐登记的 kind、明细的 charge_kind 两条约束单独 VALIDATE（不在事务里跑：867 先提交；校验只拿 SHARE UPDATE EXCLUSIVE，
-- 已有的行都满足原约束、也就满足放宽以后的）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束，不改数据。回滚：docs/rollback/868_ticket_pick_validate.down.sql。
ALTER TABLE meal_entries VALIDATE CONSTRAINT meal_entries_kind_check;
ALTER TABLE bill_lines VALIDATE CONSTRAINT bill_lines_charge_kind_check;
