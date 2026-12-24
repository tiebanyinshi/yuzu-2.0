-- 回滚 1101_dept_cost.sql（部门每月使用成本，docs/DEPT_ASSETS.md 第 3.2 节）。先停服务、先备份；先回滚 1102；只在回到这一版以前的版本时执行。
-- 会丢掉：虚拟资产「打算用几个月」、设备「按几个月摊」、从哪个月开始算的设置。库存流水、虚拟资产、资产卡片都不动。
-- 岗位只撤 1101 自己改的（照它的配置日志），门店自己加减的留着。
BEGIN;
CREATE TEMP TABLE yuzu_undo_1101 ON COMMIT DROP AS
SELECT l.position_key, a.permission, true AS was_added FROM position_config_log l CROSS JOIN LATERAL jsonb_array_elements_text(l.detail->'added') AS a (permission)
WHERE l.action = 'suggestions' AND l.detail->>'note' LIKE '%（店主 2026-12-25，迁移 1101）'
UNION
SELECT l.position_key, r.permission, false FROM position_config_log l CROSS JOIN LATERAL jsonb_array_elements_text(l.detail->'removed') AS r (permission)
WHERE l.action = 'suggestions' AND l.detail->>'note' LIKE '%（店主 2026-12-25，迁移 1101）';
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', position_key,
       jsonb_build_object('added', coalesce(jsonb_agg(permission) FILTER (WHERE NOT was_added), '[]'::jsonb),
                          'removed', coalesce(jsonb_agg(permission) FILTER (WHERE was_added), '[]'::jsonb), 'note', '回滚迁移 1101')
FROM yuzu_undo_1101 GROUP BY position_key ORDER BY position_key COLLATE "C";
DELETE FROM position_suggestions s USING yuzu_undo_1101 u WHERE u.was_added AND s.position_key = u.position_key AND s.permission = u.permission;
INSERT INTO position_suggestions (position_key, permission) SELECT position_key, permission FROM yuzu_undo_1101 WHERE NOT was_added ON CONFLICT DO NOTHING;
DELETE FROM settings WHERE key = 'dept_cost_start';
ALTER TABLE asset_cards DROP COLUMN useful_months;
ALTER TABLE virtual_assets DROP COLUMN planned_months;
DELETE FROM schema_migrations WHERE version = '1101_dept_cost.sql';
COMMIT;
