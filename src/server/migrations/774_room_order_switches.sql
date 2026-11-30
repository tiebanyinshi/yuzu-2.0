-- 8.2.37 房态中心改造第六项（店主 2026-11-30《房态中心改造》，docs/V8237_ROOM_CENTER.md 第 6 节）：房间点单能力开关（餐饮 / 水吧 / 果吧）。
-- 房型（room_categories）按房型批量设，单个房间（spaces）可以覆盖；都没设（空）为默认——维持升级前的样子：
-- 水吧、果吧都开，餐饮只在足浴房开（升级前只有足浴房有「点餐」）。开关只管新下的单，已挂未结的照常结账。
-- 风险已知：只加两列可空的文字数组（带取值检查）；不改已有数据；回滚见 docs/rollback/774_room_order_switches.down.sql。

ALTER TABLE room_categories ADD COLUMN order_outlets text[]
  CHECK (order_outlets IS NULL OR order_outlets <@ ARRAY['restaurant', 'water', 'fruit']::text[]);
COMMENT ON COLUMN room_categories.order_outlets IS '房态点单开关（迁移 774）：这个房型开放哪几样点单（restaurant 餐饮、water 水吧、fruit 果吧）；空为默认（水吧果吧开，餐饮只足浴房开）';

ALTER TABLE spaces ADD COLUMN order_outlets text[]
  CHECK (order_outlets IS NULL OR order_outlets <@ ARRAY['restaurant', 'water', 'fruit']::text[]);
COMMENT ON COLUMN spaces.order_outlets IS '房态点单开关的单间覆盖（迁移 774）：空为跟房型';
