-- 房间价格表第 5 批 5e-1：会员房费折扣按房间类型配（店主 2026-12-16 JG20；FJ12「哪些房型、哪几天打折在会员体系里配」；docs/ROOM_PRICE_TABLE.md 第 8 节第 10 条）。
-- 「新房费计价」按价格表收的房费明细记的是营业额项（1002），不再一律是部门「客房」；会员的「包房房费折扣」（discount_target = 'room'）
-- 打不打这种明细，看这一项勾了哪几个房间类型（价格表的组名）：
--   ① benefits.discount_room_groups：打哪几个房间类型（组名，全公司一套，跟权益一样不分店）；只对按价格表收的房费明细起作用，
--      旧的房费明细（部门「客房」）、派对房等的使用单房费照旧（M44）；
--   ② 已有的打客房房费的折扣项照 JG20 默认勾「足浴包房」「棋牌房」（客房、按摩类房、电竞拼豆、台位不打；轰趴房接计费单时另配），
--      版本号不动（只用来防两人同时改，这一列原来都是空）；店主在会员体系里核对、改。
-- CHECK 先 NOT VALID，1005 再 VALIDATE。
-- 风险已知：只加一列（带常量默认值，不重写表）；改已有数据只改 category = 'discount' AND discount_target = 'room' 的行的这一新列（原来都是空），
--          版本号不动；结账口径：开关关着时没有按价格表收的房费明细，这一列不起作用，
--          收的钱跟原来一样（tests/upgrade-benefit-room-groups.test.ts）。
-- 回滚：先 docs/rollback/1005_benefit_room_groups_validate.down.sql，再 docs/rollback/1004_benefit_room_groups.down.sql。

ALTER TABLE benefits ADD COLUMN discount_room_groups text[] NOT NULL DEFAULT '{}';
ALTER TABLE benefits ADD CONSTRAINT benefits_discount_room_groups_check
  CHECK (cardinality(discount_room_groups) <= 40 AND (cardinality(discount_room_groups) = 0 OR discount_target = 'room')) NOT VALID;
COMMENT ON COLUMN benefits.discount_room_groups IS '包房房费折扣打哪几个房间类型（价格表的组名，JG20）：只管按价格表收的房费明细；旧的客房房费、派对房房费照旧';

-- 风险已知：只给打客房房费的折扣项填默认的两个房间类型（JG20），别的行不动
UPDATE benefits SET discount_room_groups = ARRAY['足浴包房', '棋牌房']
WHERE category = 'discount' AND discount_target = 'room';
