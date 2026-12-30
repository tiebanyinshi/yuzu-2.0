-- 回滚 1187_ent_bar_permissions.sql：撤销迁移 1187 给娱乐部负责人（ent.lead）、娱乐部员工（ent.staff）新增的四项建议权限。
-- 只撤迁移 1187 自己实际加上的（按 1187 配置日志 detail->'added' 核对）；升级前已在后台手动授予的不动。先停服务、先备份。

WITH added AS (
  SELECT l.position_key, a.permission
  FROM position_config_log l CROSS JOIN LATERAL jsonb_array_elements_text(l.detail->'added') AS a (permission)
  WHERE l.action = 'suggestions' AND l.position_key IN ('ent.lead', 'ent.staff')
    AND l.detail->>'note' = '娱乐部开放水吧、果吧出品沽清与商品管理权限（店主 2026-12-30，迁移 1187）'
    AND a.permission IN ('dining.kitchen', 'dish.water', 'dish.fruit', 'dish.price')
),
gone AS (
  SELECT s.position_key, s.permission FROM position_suggestions s JOIN added USING (position_key, permission)
)
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', g.position_key,
  jsonb_build_object('added', '[]'::jsonb, 'removed', jsonb_agg(g.permission ORDER BY g.permission), 'note', '回滚迁移 1187')
FROM gone g GROUP BY g.position_key ORDER BY g.position_key;

DELETE FROM position_suggestions s
USING position_config_log l CROSS JOIN LATERAL jsonb_array_elements_text(l.detail->'added') AS a (permission)
WHERE l.action = 'suggestions' AND l.position_key = s.position_key AND a.permission = s.permission
  AND l.detail->>'note' = '娱乐部开放水吧、果吧出品沽清与商品管理权限（店主 2026-12-30，迁移 1187）'
  AND s.permission IN ('dining.kitchen', 'dish.water', 'dish.fruit', 'dish.price');

DELETE FROM schema_migrations WHERE version = '1187_ent_bar_permissions.sql';
