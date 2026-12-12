-- yuzu:no-transaction
-- 成本卡导入加后台页面入口接 888：「操作编号」「确认作废」的类型约束单独 VALIDATE
-- （不在事务里跑：888 先提交；校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束，不改数据。回滚：docs/rollback/889_cost_card_imports_validate.down.sql。
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
