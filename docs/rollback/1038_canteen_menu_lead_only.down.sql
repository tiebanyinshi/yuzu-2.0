-- 回滚 1038_canteen_menu_lead_only.sql：恢复 kitchen.staff 的 canteen.menu 默认建议权限。

INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', key, '{"added": ["canteen.menu"], "removed": [], "note": "回滚迁移 1038：恢复出品部员工的 canteen.menu 建议权限"}'::jsonb
FROM position_catalog
WHERE key = 'kitchen.staff';

INSERT INTO position_suggestions (position_key, permission)
SELECT key, 'canteen.menu'
FROM position_catalog
WHERE key = 'kitchen.staff'
ON CONFLICT DO NOTHING;

DELETE FROM schema_migrations WHERE version = '1038_canteen_menu_lead_only.sql';
