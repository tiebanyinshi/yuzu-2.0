-- 康美部权限专项调整与房间默认点单开关规则（店主 2026-12-19，docs/POSITIONS_V8118.md 第 7 节、docs/CRM_ROOM_FLOW.md 第 74 节）：
--   ① 岗位建议权限同步：
--      - 康美部员工（kangmei.staff）：移除 frontdesk.read、frontdesk.operate，新增 dining.orderRestaurant、dining.voidRestaurant；
--      - 康美部负责人（kangmei.lead）：移除 frontdesk.read、frontdesk.operate、frontdesk.correct，新增 dining.orderRestaurant、dining.voidRestaurant；
--      仅记实际新增/移除项到 position_config_log（只追加）；不动个人微调（staff.permission_adjust）与其他岗位；不改已有业务数据。
--   ② 房间点单默认开关说明更新：未显式配置 order_outlets（NULL）时，仅足浴房、客房、轰趴房默认开放餐饮、水吧、果吧，其余房型默认关闭。
-- 风险已知：同步两个康美部内置岗位的建议权限（移除前台发卡台与纠错权限，补齐餐厅点单与退菜权限）；所有康美房内核心与附属操作已在代码层与前台权限解耦。
-- 回滚见 docs/rollback/1033_kangmei_perms_room_orders.down.sql

WITH spec (position_key, to_add, to_remove) AS (
  VALUES
    ('kangmei.lead',  ARRAY['dining.orderRestaurant', 'dining.voidRestaurant'], ARRAY['frontdesk.correct', 'frontdesk.operate', 'frontdesk.read']),
    ('kangmei.staff', ARRAY['dining.orderRestaurant', 'dining.voidRestaurant'], ARRAY['frontdesk.operate', 'frontdesk.read'])
),
diff AS (
  SELECT
    c.key AS position_key,
    ARRAY(
      SELECT p FROM unnest(sp.to_add) AS p
      WHERE NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key AND s.permission = p)
      ORDER BY p
    ) AS added,
    ARRAY(
      SELECT p FROM unnest(sp.to_remove) AS p
      WHERE EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key AND s.permission = p)
      ORDER BY p
    ) AS removed
  FROM position_catalog c
  JOIN spec sp ON sp.position_key = c.key
)
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT
  NULL,
  'suggestions',
  d.position_key,
  jsonb_build_object(
    'added', to_jsonb(d.added),
    'removed', to_jsonb(d.removed),
    'note', '康美部权限专项调整：移除前台权限并放开餐厅点单退菜（店主 2026-12-19，迁移 1033）'
  )
FROM diff d
WHERE cardinality(d.added) > 0 OR cardinality(d.removed) > 0
ORDER BY d.position_key;

INSERT INTO position_suggestions (position_key, permission)
SELECT c.key, p.permission
FROM position_catalog c
CROSS JOIN (VALUES ('dining.orderRestaurant'), ('dining.voidRestaurant')) AS p (permission)
WHERE c.key IN ('kangmei.lead', 'kangmei.staff')
ON CONFLICT DO NOTHING;

DELETE FROM position_suggestions s
USING (
  VALUES
    ('kangmei.lead',  'frontdesk.read'),
    ('kangmei.lead',  'frontdesk.operate'),
    ('kangmei.lead',  'frontdesk.correct'),
    ('kangmei.staff', 'frontdesk.read'),
    ('kangmei.staff', 'frontdesk.operate')
) AS r (position_key, permission)
WHERE s.position_key = r.position_key AND s.permission = r.permission;

COMMENT ON COLUMN room_categories.order_outlets IS '房态点单开关（迁移 774、1033）：这个房型开放哪几样点单（restaurant 餐饮、water 水吧、fruit 果吧）；空为默认（仅足浴房、客房、轰趴房开餐饮、水吧、果吧，其余房型默认关闭）';
