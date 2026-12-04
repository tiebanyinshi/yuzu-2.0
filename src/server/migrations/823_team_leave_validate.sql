-- yuzu:no-transaction
-- 8.3.39 接 822：来访新加的外键与约束、操作编号与「确认作废」的类型约束单独 VALIDATE（新加的列全是空，校验很快）；
-- 建办离场的员工的外键索引、按同行组找离场成员的索引（收银台「团队待结」）。
-- （不在事务里跑：822 那一批先提交；校验只拿 SHARE UPDATE EXCLUSIVE。）索引不用 CONCURRENTLY（同 819 的说明：升级用例整份执行迁移文件），
-- 都是部分索引、新列全空，建得很快。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束、建索引，不改数据。回滚：docs/rollback/823_team_leave_validate.down.sql。
ALTER TABLE visits VALIDATE CONSTRAINT visits_team_left_by_fkey;
ALTER TABLE visits VALIDATE CONSTRAINT visits_team_left_check;
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
CREATE INDEX IF NOT EXISTS visits_team_left_by_fk_idx ON visits (team_left_by) WHERE team_left_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS visits_team_left_open_idx ON visits (group_id) WHERE team_left_at IS NOT NULL AND status = 'open';
