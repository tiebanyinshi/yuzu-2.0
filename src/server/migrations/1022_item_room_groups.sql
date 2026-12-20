-- 按摩项目分类（店主 2026-12-18：「每个项目能配置到对应的项目分类」「项目还可以调整项目分类，项目分类可以增加可以改名字」；设计见 docs/ITEM_ROOM_GROUPS.md）。
-- 项目分类就是「房间 → 项目与房间」那张表的行，只管排房：前台先选房间列哪些项目、先选项目列哪些房间、自动排房先排首选。
-- 收银项目原来的分类（提成、券的适用分类、部门营业额、数字快捷键按它算）不动。外键的 VALIDATE 与索引在 1023。
-- 回滚见 docs/rollback/1022_item_room_groups.down.sql。
CREATE TABLE IF NOT EXISTS item_room_groups (
  id bigserial PRIMARY KEY,
  name text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT item_room_groups_name_check CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 20),
  CONSTRAINT item_room_groups_name_key UNIQUE (name)
);
COMMENT ON TABLE item_room_groups IS '按摩项目分类（店主 2026-12-18）：「房间 → 项目与房间」那张表的行，全公司一份；后台「价目与套餐 → 按摩项目分类」新增、改名、排顺序、删除空的。只管排房，不影响收银分类';
COMMENT ON COLUMN item_room_groups.name IS '项目分类名称（1–20 个字，不重名）；房态中心规则里房型能做、首选的项目分类按这个名字存，改名时一起改';
COMMENT ON COLUMN item_room_groups.sort_order IS '在「项目与房间」表里的先后，小的在前';

ALTER TABLE service_items ADD COLUMN IF NOT EXISTS room_group_id bigint;
COMMENT ON COLUMN service_items.room_group_id IS '这个项目归哪个按摩项目分类（item_room_groups.id）；空 = 按项目原来的分类排房（升级前一样）。只对要技师的项目有用';
ALTER TABLE service_items ADD CONSTRAINT service_items_room_group_id_fkey FOREIGN KEY (room_group_id) REFERENCES item_room_groups (id) NOT VALID;

-- 按现在在用、要技师的项目的分类建好项目分类（顺序与「项目与房间」现在的行一样：按项目排在最前的那一个排；最多 40 个，与一个房型最多勾 40 类一致）。
-- 本店（编号 1）有生效的全品类价目表时只按价目表「按摩及助浴价格」里的项目建（店主 2026-12-18「只列价目表的，其余停用」，XF7）：
-- 对接了价目表、分类编码是按摩板块的那些；不在价目表里的（技师项目正式表另建的等）不建行，照原来的分类排房，在「按摩项目分类」页单列、停用。
INSERT INTO item_room_groups (name, sort_order)
SELECT s.name, (row_number() OVER (ORDER BY s.first, s.name))::int
FROM (
  SELECT btrim(category) AS name, min(coalesce(catalog_sort, sort_order)) AS first
  FROM service_items i
  WHERE active AND technician_required AND btrim(category) <> '' AND char_length(btrim(category)) <= 20
    AND (
      NOT EXISTS (SELECT 1 FROM price_catalog_sets WHERE store_id = 1 AND status = 'active')
      OR (i.catalog_category_code LIKE 'massage.%' AND EXISTS (SELECT 1 FROM price_catalog_links l WHERE l.store_id = 1 AND l.item_id = i.id))
    )
  GROUP BY 1
  ORDER BY 2, 1
  LIMIT 40
) s
ON CONFLICT (name) DO NOTHING;

-- 风险已知：只给本迁移新加的 room_group_id 填值（原来全是空），项目原有的列都不改；项目分类的名称就是项目现在的分类，房间能做哪些项目、首选哪些与升级前一样。
UPDATE service_items i SET room_group_id = g.id
FROM item_room_groups g
WHERE i.room_group_id IS NULL AND i.technician_required AND btrim(i.category) = g.name;
