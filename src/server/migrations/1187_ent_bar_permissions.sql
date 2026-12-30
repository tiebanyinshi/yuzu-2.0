-- 娱乐部开放水吧、果吧运营：吧台出品与今日沽清（dining.kitchen）及水吧、果吧商品管理与新建定价/改价（dish.water、dish.fruit、dish.price）
-- （店主 2026-12-30 直接指示：「把水吧、果吧的入口和下单权限放给娱乐部员工，同时需要把对水吧、果吧的商品管理和沽清功能也放给他们」）。
-- 娱乐部负责人（ent.lead）与娱乐部员工（ent.staff）原本已有水吧/果吧下单与退菜权限（dining.order / orderWater / orderFruit / voidWater / voidFruit），
-- 本迁移为两个岗位的建议权限补齐 dining.kitchen、dish.water、dish.fruit、dish.price 四项（服务端按出品口校验，不含 dish.restaurant，不能改餐厅菜品）。
-- 只记实际新加上的项；之前已手工开启的不重复记；不改任何账本、业务单据或表结构。
-- 回滚见 docs/rollback/1187_ent_bar_permissions.down.sql

INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', c.key,
  jsonb_build_object(
    'added', to_jsonb(ARRAY(SELECT p FROM unnest(ARRAY['dining.kitchen', 'dish.water', 'dish.fruit', 'dish.price']) AS p
      WHERE NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key AND s.permission = p) ORDER BY p)),
    'removed', '[]'::jsonb,
    'note', '娱乐部开放水吧、果吧出品沽清与商品管理权限（店主 2026-12-30，迁移 1187）')
FROM position_catalog c
WHERE c.key IN ('ent.lead', 'ent.staff')
  AND EXISTS (SELECT 1 FROM unnest(ARRAY['dining.kitchen', 'dish.water', 'dish.fruit', 'dish.price']) AS p
    WHERE NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key AND s.permission = p))
ORDER BY c.key;

INSERT INTO position_suggestions (position_key, permission)
SELECT c.key, p.permission
FROM position_catalog c CROSS JOIN (VALUES ('dining.kitchen'), ('dish.water'), ('dish.fruit'), ('dish.price')) AS p (permission)
WHERE c.key IN ('ent.lead', 'ent.staff')
ON CONFLICT DO NOTHING;
