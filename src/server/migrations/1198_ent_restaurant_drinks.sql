-- 娱乐部开放「餐饮酒水」的点单与退单（店主 2026-12-31，issue #1230，docs/POSITIONS_V8118.md 第 9 节）：
--   ① 娱乐部负责人（ent.lead）、员工（ent.staff）的建议权限：新增 dining.orderRestaurantDrinks（在餐厅下单，仅酒水）、
--      dining.voidRestaurantDrinks（退菜：餐厅酒水），移除整个餐厅的 dining.orderRestaurant、dining.voidRestaurant（餐品不能点、不能退）；
--      仅记实际新增/移除项到 position_config_log（只追加）；不动其他岗位、个人微调（staff.permission_adjust）、
--      后台岗位调整（settings.position_permissions）与旧岗位规则；
--   ② 房间点单默认开关的说明更新：没设过 order_outlets 的棋牌、电竞等娱乐房型也默认开放（默认值在代码里，不改已存的开关）。
-- 不改任何账本、业务单据或表结构。
-- 风险已知：只按店主决定调整娱乐部两个内置岗位的默认建议权限，不影响已有单据与账本；回滚见 docs/rollback/1198_ent_restaurant_drinks.down.sql。

WITH spec (to_add, to_remove) AS (
  VALUES (ARRAY['dining.orderRestaurantDrinks', 'dining.voidRestaurantDrinks'], ARRAY['dining.orderRestaurant', 'dining.voidRestaurant'])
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
  FROM position_catalog c CROSS JOIN spec sp
  WHERE c.key IN ('ent.lead', 'ent.staff')
)
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT
  NULL,
  'suggestions',
  d.position_key,
  jsonb_build_object(
    'added', to_jsonb(d.added),
    'removed', to_jsonb(d.removed),
    'note', '娱乐部在餐厅只点、只退酒水，不再点餐品（店主 2026-12-31，迁移 1198）'
  )
FROM diff d
WHERE cardinality(d.added) > 0 OR cardinality(d.removed) > 0
ORDER BY d.position_key;

INSERT INTO position_suggestions (position_key, permission)
SELECT c.key, p.permission
FROM position_catalog c CROSS JOIN (VALUES ('dining.orderRestaurantDrinks'), ('dining.voidRestaurantDrinks')) AS p (permission)
WHERE c.key IN ('ent.lead', 'ent.staff')
ON CONFLICT DO NOTHING;

DELETE FROM position_suggestions
WHERE position_key IN ('ent.lead', 'ent.staff') AND permission IN ('dining.orderRestaurant', 'dining.voidRestaurant');

COMMENT ON COLUMN room_categories.order_outlets IS '房态点单开关（迁移 774、1033、1198）：这个房型开放哪几样点单（restaurant 餐饮、water 水吧、fruit 果吧）；空为默认（足浴房、客房、轰趴房和棋牌、电竞等娱乐房开餐饮、水吧、果吧，其余房型默认关闭）';
