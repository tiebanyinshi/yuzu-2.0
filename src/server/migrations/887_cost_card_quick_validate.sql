-- yuzu:no-transaction
-- 成本卡第三次开发接 886：cost_cards 新加的外键、CHECK 与「操作编号」「确认作废」的类型约束单独 VALIDATE
-- （不在事务里跑：886 先提交；校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束，不改数据。回滚：docs/rollback/887_cost_card_quick_validate.down.sql。
ALTER TABLE cost_cards VALIDATE CONSTRAINT cost_cards_dept_check;
ALTER TABLE cost_cards VALIDATE CONSTRAINT cost_cards_revises_id_fkey;
ALTER TABLE cost_cards VALIDATE CONSTRAINT cost_cards_revised_by_fkey;
ALTER TABLE cost_cards VALIDATE CONSTRAINT cost_cards_revised_check;
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
