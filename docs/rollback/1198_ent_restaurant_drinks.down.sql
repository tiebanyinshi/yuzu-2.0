-- 回滚 1198_ent_restaurant_drinks.sql：
-- 按最近一次迁移 1198 的配置日志精准还原：仅删掉 1198 自己加上的权限、仅补回 1198 自己移除的权限，不碰迁移前或迁移后超级管理员已做过的手工增减；
-- 删除 schema_migrations 记录。接口与默认规则代码变更随版本回退收回。先停服务、先备份。

WITH latest AS (
  SELECT DISTINCT ON (l.position_key) l.position_key, l.detail
  FROM position_config_log l
  WHERE l.action = 'suggestions'
    AND l.position_key IN ('ent.lead', 'ent.staff')
    AND l.detail->>'note' = '娱乐部在餐厅只点、只退酒水，不再点餐品（店主 2026-12-31，迁移 1198）'
  ORDER BY l.position_key, l.id DESC
),
plan AS (
  SELECT
    lt.position_key,
    ARRAY(
      SELECT p FROM jsonb_array_elements_text(coalesce(lt.detail->'removed', '[]'::jsonb)) AS p
      WHERE NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = lt.position_key AND s.permission = p)
      ORDER BY p
    ) AS to_restore,
    ARRAY(
      SELECT p FROM jsonb_array_elements_text(coalesce(lt.detail->'added', '[]'::jsonb)) AS p
      WHERE EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = lt.position_key AND s.permission = p)
      ORDER BY p
    ) AS to_remove
  FROM latest lt
),
log_done AS (
  INSERT INTO position_config_log (staff_id, action, position_key, detail)
  SELECT
    NULL,
    'suggestions',
    pl.position_key,
    jsonb_build_object(
      'added', to_jsonb(pl.to_restore),
      'removed', to_jsonb(pl.to_remove),
      'note', '回滚迁移 1198'
    )
  FROM plan pl
  WHERE cardinality(pl.to_restore) > 0 OR cardinality(pl.to_remove) > 0
  ORDER BY pl.position_key
  RETURNING position_key
),
del_done AS (
  DELETE FROM position_suggestions s
  USING plan pl, unnest(pl.to_remove) AS p (permission)
  WHERE s.position_key = pl.position_key AND s.permission = p.permission
  RETURNING s.position_key
)
INSERT INTO position_suggestions (position_key, permission)
SELECT pl.position_key, p.permission
FROM plan pl
CROSS JOIN LATERAL unnest(pl.to_restore) AS p (permission)
JOIN position_catalog c ON c.key = pl.position_key
ON CONFLICT DO NOTHING;

COMMENT ON COLUMN room_categories.order_outlets IS '房态点单开关（迁移 774、1033）：这个房型开放哪几样点单（restaurant 餐饮、water 水吧、fruit 果吧）；空为默认（仅足浴房、客房、轰趴房开餐饮、水吧、果吧，其余房型默认关闭）';

DELETE FROM schema_migrations WHERE version = '1198_ent_restaurant_drinks.sql';
