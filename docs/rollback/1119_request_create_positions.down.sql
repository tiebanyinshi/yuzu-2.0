-- 回滚 1119_request_create_positions.sql：照 1119 那几条配置日志（note 相同）把「提部门采购需求单」去掉，每个岗位记一条回滚日志（配置日志只追加）。
-- 1119 以前就有这项的岗位不在日志里，不动。先停服务、先备份。
BEGIN;
WITH undo AS (
  SELECT DISTINCT l.position_key FROM position_config_log l
  WHERE l.action = 'suggestions' AND l.detail->>'note' = '各部门负责人与员工都能提申购（店主 2026-12-25，DA18，迁移 1119）'
    AND EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = l.position_key AND s.permission = 'request.create')
)
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', u.position_key,
  jsonb_build_object('added', '[]'::jsonb, 'removed', '["request.create"]'::jsonb, 'note', '回滚迁移 1119')
FROM undo u ORDER BY u.position_key COLLATE "C";
DELETE FROM position_suggestions s USING position_config_log l
WHERE l.action = 'suggestions' AND l.detail->>'note' = '各部门负责人与员工都能提申购（店主 2026-12-25，DA18，迁移 1119）'
  AND s.position_key = l.position_key AND s.permission = 'request.create';
DELETE FROM schema_migrations WHERE version = '1119_request_create_positions.sql';
COMMIT;
