-- 回滚 1143_hr_import_cross_dept.sql：照 1143 的配置日志把人力行政部负责人的「跨部门批量开通员工账号」（hr.importCrossDept）建议权限去掉，
-- 并追加一条回滚日志（配置日志只追加）。先停服务、先备份。
BEGIN;
WITH undo AS (
  SELECT DISTINCT l.position_key FROM position_config_log l
  WHERE l.action = 'suggestions' AND l.detail->>'note' = '人力行政部负责人默认可跨部门批量开通员工账号（店主 2026-12-25，迁移 1143）'
    AND EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = l.position_key AND s.permission = 'hr.importCrossDept')
)
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', u.position_key,
  jsonb_build_object('added', '[]'::jsonb, 'removed', '["hr.importCrossDept"]'::jsonb, 'note', '回滚迁移 1143')
FROM undo u ORDER BY u.position_key COLLATE "C";
DELETE FROM position_suggestions s USING position_config_log l
WHERE l.action = 'suggestions' AND l.detail->>'note' = '人力行政部负责人默认可跨部门批量开通员工账号（店主 2026-12-25，迁移 1143）'
  AND s.position_key = l.position_key AND s.permission = 'hr.importCrossDept';
DELETE FROM schema_migrations WHERE version = '1143_hr_import_cross_dept.sql';
COMMIT;
