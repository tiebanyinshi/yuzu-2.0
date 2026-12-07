-- yuzu:no-transaction
-- 1206-05 接 872：「确认作废」的类型约束单独 VALIDATE（不在事务里跑：872 先提交；校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束，不改数据。回滚：docs/rollback/873_room_wait_fence_validate.down.sql。
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
