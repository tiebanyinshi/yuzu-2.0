-- 康美部房内六项操作（RF125）。新账号和已有账号登录时都从岗位建议权限计算。不改个人微调，不授予钟房派钟或补单。
-- 风险已知：按岗位增加房内项目操作及查看完整房内明细的权限，仅记录实际新增。总经办按现行模板同步。
-- 回滚见 docs/rollback/1019_kangmei_room_sessions.down.sql
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', c.key,
  jsonb_build_object('added', '["room.session"]'::jsonb, 'removed', '[]'::jsonb, 'note', '康美部在房内操作项目（店主 2026-12-18，迁移 1019）')
FROM position_catalog c
WHERE c.key IN ('kangmei.lead', 'kangmei.staff', 'gmo')
  AND NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key AND s.permission = 'room.session')
ORDER BY c.key;

INSERT INTO position_suggestions (position_key, permission)
SELECT c.key, 'room.session'
FROM position_catalog c
WHERE c.key IN ('kangmei.lead', 'kangmei.staff', 'gmo')
ON CONFLICT DO NOTHING;
