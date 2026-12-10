-- 菜单配置第 2 批（店主 2026-12-10 MC10、MC12，docs/MENU_CONFIG.md 第 3.6 节）：分区列表与自助开关。
--   dining_zones：这家店的桌台分区（散桌、景观包厢……），后台「餐饮设置 → 分区」里加、改名、排序、停用；每个分区一个「自助餐」开关。
--   桌台照旧把分区名存在 dining_tables.area（小程序读这一列，不改名不删）；分区改名时桌台、区域打印机一起改。
--   原来写死的四个分区、桌台在用的别的区名、区域打印机配过的区名、电子菜单里勾过的自助餐区都搬进来；
--   自助开关 = 原来电子菜单设置里「自助餐」开着、并且勾了这个区（关着的一律关），升级后哪几个区是自助餐区和原来一样。
--   新表，约束直接建（表是空的，不用先 NOT VALID）；外键都有索引。不存金额。
-- 风险已知：只新建一张表并往里写；不改桌台、打印机、电子菜单设置里已有的数据（电子菜单设置里原来的两项留着不用，回滚时照分区写回）。
-- 回滚：docs/rollback/924_dining_zones.down.sql。

CREATE TABLE dining_zones (
  id          bigserial PRIMARY KEY,
  store_id    bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  -- 与桌台的区域同一个上限（MAX_TABLE_AREA）；存的时候已去掉首尾空格
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 12 AND name = btrim(name)),
  sort_order  integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active      boolean NOT NULL DEFAULT true,
  buffet      boolean NOT NULL DEFAULT false,
  updated_by  bigint REFERENCES staff (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
-- 一家店里分区名不重复（与桌台的区域按原样对上，不分大小写的处理）；也是按门店查的索引
CREATE UNIQUE INDEX dining_zones_store_name_key ON dining_zones (store_id, name);
CREATE INDEX dining_zones_updated_by_idx ON dining_zones (updated_by);
COMMENT ON TABLE dining_zones IS '菜单配置第 2 批：桌台分区（名称、排序、停用、自助开关）；桌台的 area 存分区名，改名时一起改；开了自助的分区开台就是自助桌；不存金额';
COMMENT ON COLUMN dining_zones.active IS '停用的分区里的桌不能开台、不能换台过去（已经开着的照旧到结束）';
COMMENT ON COLUMN dining_zones.buffet IS '自助餐开关（MC10）：开着的分区开台就是自助桌（开台时定、之后不变）';

-- ① 原来写死的四个分区（每家店都有，8.1.7 CF5）
INSERT INTO dining_zones (store_id, name, sort_order)
SELECT s.id, z.name, z.ord
FROM stores s CROSS JOIN (VALUES ('散桌', 10), ('景观包厢', 20), ('休闲水吧区', 30), ('休息果吧区', 40)) AS z (name, ord);

-- ② 桌台在用的别的区名、区域打印机配过的区名（排在四个后面，按名称）
INSERT INTO dining_zones (store_id, name, sort_order)
SELECT a.store_id, a.area, 100 + (row_number() OVER (PARTITION BY a.store_id ORDER BY a.area))::int
FROM (
  SELECT DISTINCT store_id, btrim(area) AS area FROM dining_tables WHERE btrim(area) <> '' AND char_length(btrim(area)) <= 12
  UNION
  SELECT store_id, area FROM kitchen_area_printers WHERE area <> '' AND char_length(area) <= 12
) a
WHERE NOT EXISTS (SELECT 1 FROM dining_zones z WHERE z.store_id = a.store_id AND z.name = a.area);

-- ③ 电子菜单里勾过的自助餐区：每家店用它自己的设置（第二家店单独设过的用 store_settings，没设过的和本店一样用 settings）；
--    没有这一行时按原来的默认（开关开着、一个区都没勾）。还没有的区名先补进列表（原来后台标「没有桌了」的那种）
CREATE TEMP TABLE dining_zone_buffet_seed ON COMMIT DROP AS
SELECT s.id AS store_id, area
FROM stores s
CROSS JOIN LATERAL (
  SELECT coalesce(
    (SELECT ss.value FROM store_settings ss WHERE ss.store_id = s.id AND s.id <> 1 AND ss.key = 'emenu_rules'),
    (SELECT st.value FROM settings st WHERE st.key = 'emenu_rules')
  ) AS v
) e
CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(e.v -> 'buffetAreas') = 'array' THEN e.v -> 'buffetAreas' ELSE '[]'::jsonb END) AS area
WHERE coalesce((e.v ->> 'buffetEnabled')::boolean, true)
  AND btrim(area) <> '' AND char_length(btrim(area)) <= 12;

INSERT INTO dining_zones (store_id, name, sort_order)
SELECT b.store_id, btrim(b.area), 200 + (row_number() OVER (PARTITION BY b.store_id ORDER BY btrim(b.area)))::int
FROM (SELECT DISTINCT store_id, area FROM dining_zone_buffet_seed) b
WHERE NOT EXISTS (SELECT 1 FROM dining_zones z WHERE z.store_id = b.store_id AND z.name = btrim(b.area));

UPDATE dining_zones z SET buffet = true
FROM dining_zone_buffet_seed b
WHERE z.store_id = b.store_id AND z.name = btrim(b.area);
