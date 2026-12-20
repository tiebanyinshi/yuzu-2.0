-- 回滚 1019_kangmei_room_sessions.sql：康美部负责人、康美部员工、总经办的建议权限去掉 1019 加上的「房内项目操作」（配置日志只追加，记一条去掉的）。
-- 只撤迁移 1019 自己加的：照 1019 那一条配置日志里 added 写的去掉；超级管理员在 1019 以前就在「岗位权限」里加过的（没有 1019 的日志）不动。
-- 接口、页面的放宽在代码里，回到上一版本就收回；这里不用管。先停服务、先备份。

WITH gone AS (
  SELECT s.position_key FROM position_suggestions s
  WHERE s.permission = 'room.session'
    AND EXISTS (
      SELECT 1 FROM position_config_log l
      WHERE l.action = 'suggestions' AND l.position_key = s.position_key
        AND l.detail->>'note' = '康美部在房内操作项目（店主 2026-12-18，迁移 1019）'
        AND l.detail->'added' ? 'room.session')
)
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', g.position_key, jsonb_build_object('added', '[]'::jsonb, 'removed', '["room.session"]'::jsonb, 'note', '回滚迁移 1019')
FROM gone g ORDER BY g.position_key;

DELETE FROM position_suggestions s
WHERE s.permission = 'room.session'
  AND EXISTS (
    SELECT 1 FROM position_config_log l
    WHERE l.action = 'suggestions' AND l.position_key = s.position_key
      AND l.detail->>'note' = '康美部在房内操作项目（店主 2026-12-18，迁移 1019）'
      AND l.detail->'added' ? 'room.session');

DELETE FROM schema_migrations WHERE version = '1019_kangmei_room_sessions.sql';
