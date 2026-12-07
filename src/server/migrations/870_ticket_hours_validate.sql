-- yuzu:no-transaction
-- 接 869（门票 12 / 24 小时拆成两种票种）：单独校验 ticket_types_hours_check（不在事务里跑：869 先提交；这一列刚加、都是空，校验不会失败）。
-- 已做过的再跑一遍什么也不做。风险已知：只校验约束，不改数据。回滚：docs/rollback/870_ticket_hours_validate.down.sql。
ALTER TABLE ticket_types VALIDATE CONSTRAINT ticket_types_hours_check;
