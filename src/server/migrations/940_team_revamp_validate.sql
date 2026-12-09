-- yuzu:no-transaction
-- 收银台改版 ⑥ 接 939：操作编号与「确认作废」的类型约束（追加了 team_preauth）单独 VALIDATE。
-- 已做过的再跑一遍什么也不做。风险已知：只校验约束，不改数据。回滚：docs/rollback/940_team_revamp_validate.down.sql。
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
