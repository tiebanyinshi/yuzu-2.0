-- 回滚 1167_taige_locker_sync.sql（泰格 V4.0 衣柜同步与柜况权限收敛，docs/LOCKERS_V8149.md 第 9 节）。
-- 先停服务、先备份；先回滚 1168_taige_locker_sync_validate.down.sql；只在回到本版以前的版本时执行。
-- 会丢掉：locker_sync_states 里的泰格同步与对账缓存（审计日志里的同步记录保留），并撤回 1167 写入的 frontdesk.lockers 岗位默认建议权限。
BEGIN;
WITH undo AS (
  SELECT DISTINCT l.position_key FROM position_config_log l
  WHERE l.action = 'suggestions'
    AND l.detail->>'note' = '柜况与衣柜远程开柜权限默认仅授前厅部、总经办、技术支持部与总裁（店主 2026-12-27，迁移 1167）'
    AND EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = l.position_key AND s.permission = 'frontdesk.lockers')
)
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', u.position_key,
  jsonb_build_object('added', '[]'::jsonb, 'removed', '["frontdesk.lockers"]'::jsonb, 'note', '回滚迁移 1167')
FROM undo u ORDER BY u.position_key COLLATE "C";

DELETE FROM position_suggestions s USING position_config_log l
WHERE l.action = 'suggestions'
  AND l.detail->>'note' = '柜况与衣柜远程开柜权限默认仅授前厅部、总经办、技术支持部与总裁（店主 2026-12-27，迁移 1167）'
  AND s.position_key = l.position_key AND s.permission = 'frontdesk.lockers';

DROP TABLE IF EXISTS locker_sync_states;
DELETE FROM schema_migrations WHERE version = '1167_taige_locker_sync.sql';
COMMIT;
