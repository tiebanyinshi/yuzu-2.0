-- 柚子饭堂菜单权限收紧（店主 2026-12-20）：
--   1. canteen.menu（改菜单、后台导入一周菜单与调整开饭时间）仅保留给出品部负责人（kitchen.lead），
--      从普通出品部员工（kitchen.staff）的默认建议权限中收回。
--   2. 与 src/shared/positions.ts 的 POSITION_DEFAULTS 保持一致。
-- 回滚：docs/rollback/1038_canteen_menu_lead_only.down.sql。

INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', key, '{"added": [], "removed": ["canteen.menu"], "note": "柚子饭堂：改菜单、导入一周菜单与开饭时间仅保留给出品部负责人，从出品部普通员工收回（迁移 1038）"}'::jsonb
FROM position_catalog
WHERE key = 'kitchen.staff'
  AND EXISTS (
    SELECT 1 FROM position_suggestions
    WHERE position_key = 'kitchen.staff' AND permission = 'canteen.menu'
  );

DELETE FROM position_suggestions
WHERE position_key = 'kitchen.staff' AND permission = 'canteen.menu';
