-- yuzu:no-transaction
-- 8.2.46 接 782：业财法审批「确认作废」两张表的类型约束在 782 里先 NOT VALID 加上，这里单独 VALIDATE（AGENTS 库结构规范，Codex 审查 #102）。
-- 不在事务里跑：782 那一批先提交、放掉换约束的强锁，校验旧行时只拿 SHARE UPDATE EXCLUSIVE，不挡读写。已校验过的再跑一遍什么也不做。
-- 风险已知：只校验约束，不改数据。回滚：docs/rollback/783_gf_op_fences_validate.down.sql（什么也不用做）。
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
