-- yuzu:no-transaction
-- 接 878（6 小时浴票 + 畅玩券）：单独校验三条约束（不在事务里跑：878 先提交；878 只放宽了约束，已有的行都满足，校验不会失败）。
-- 已做过的再跑一遍什么也不做。风险已知：只校验约束，不改数据。回滚：docs/rollback/879_play_pass_validate.down.sql。
ALTER TABLE ticket_types VALIDATE CONSTRAINT ticket_types_hours_check;
ALTER TABLE bill_lines VALIDATE CONSTRAINT bill_lines_charge_kind_check;
ALTER TABLE bill_line_discounts VALIDATE CONSTRAINT bill_line_discounts_rule_check;
