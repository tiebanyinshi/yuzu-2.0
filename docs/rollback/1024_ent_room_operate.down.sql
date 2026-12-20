-- 回滚 1024_ent_room_operate.sql：娱乐部负责人、员工的建议权限去掉 1024 加上的「客房入住、退房」（配置日志只追加，记一条去掉的）。
-- 只撤迁移 1024 自己加的：照 1024 那一条配置日志里 added 写的去掉；超级管理员在 1024 以前就在「岗位权限」里加过的（没有 1024 的日志）不动。
-- 页面上「开房」按钮在代码里，回到上一版本就跟着权限收回；这里不用管。先停服务、先备份。

WITH gone AS (
  SELECT s.position_key FROM position_suggestions s
  WHERE s.permission = 'room.operate'
    AND EXISTS (
      SELECT 1 FROM position_config_log l
      WHERE l.action = 'suggestions' AND l.position_key = s.position_key
        AND l.detail->>'note' = '娱乐部开开单即占用的房（店主 2026-12-18 RF135，迁移 1024）'
        AND l.detail->'added' ? 'room.operate')
)
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', g.position_key, jsonb_build_object('added', '[]'::jsonb, 'removed', '["room.operate"]'::jsonb, 'note', '回滚迁移 1024')
FROM gone g ORDER BY g.position_key;

DELETE FROM position_suggestions s
WHERE s.permission = 'room.operate'
  AND EXISTS (
    SELECT 1 FROM position_config_log l
    WHERE l.action = 'suggestions' AND l.position_key = s.position_key
      AND l.detail->>'note' = '娱乐部开开单即占用的房（店主 2026-12-18 RF135，迁移 1024）'
      AND l.detail->'added' ? 'room.operate');

DELETE FROM schema_migrations WHERE version = '1024_ent_room_operate.sql';
