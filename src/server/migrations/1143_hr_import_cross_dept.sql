-- 跨部门批量开通员工账号（店主 2026-12-25）：新增权限「跨部门批量开通员工账号」（hr.importCrossDept），
-- 允许有该权限的人事在「组织架构 → 批量开通」里直接批量创建其他部门的「员工」账号与档案（不含部门负责人、总经办、总裁与技术支持部）。
--   · 默认只给人力行政部负责人（hr.lead）；人力行政部员工与其他部门默认不给，如需可在「岗位权限」或员工「逐项微调」中按需勾选；
--   · 照 1119、1131 的写法：先写配置日志，再按日志加进 position_suggestions，回滚照同一条日志撤回，不碰超级管理员手工调整过的项。
-- 风险已知：只给人力行政部负责人加一项岗位建议权限，不改已有员工账号、员工档案与业务数据。
-- 回滚：docs/rollback/1143_hr_import_cross_dept.down.sql。

INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', c.key,
  jsonb_build_object('added', '["hr.importCrossDept"]'::jsonb, 'removed', '[]'::jsonb, 'note', '人力行政部负责人默认可跨部门批量开通员工账号（店主 2026-12-25，迁移 1143）')
FROM position_catalog c
WHERE c.key = 'hr.lead'
  AND NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key AND s.permission = 'hr.importCrossDept')
ORDER BY c.key COLLATE "C";

INSERT INTO position_suggestions (position_key, permission)
SELECT l.position_key, 'hr.importCrossDept'
FROM position_config_log l
WHERE l.action = 'suggestions' AND l.detail->>'note' = '人力行政部负责人默认可跨部门批量开通员工账号（店主 2026-12-25，迁移 1143）'
ON CONFLICT DO NOTHING;
