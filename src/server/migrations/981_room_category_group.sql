-- 房态房型分大类（店主 2026-12-10：按摩房下分按摩中式房、按摩泰式房，足浴房下分情侣足浴房、足浴棋牌房、足浴投影房；
-- 后台能调房型与板块归属，设计见 docs/CRM_ROOM_FLOW.md 第 18 节）。
--   房型加「大类」group_name：房态页上同一个大类的房型合成一个页签，页签里再按房型分；空着 = 这个房型自己就是一个大类（升级前的样子）。
--   板块不加列：用房型台账导入时就有的 crm_module（「CRM模块」那一列，迁移 910），写「康美养生」「休闲娱乐」的照写的分，
--   空着或写别的（旧模版默认的「房态中心」）照旧按后台「按部门划分」的业态分。这里只把它的注释写清楚。
-- 只加一列（有默认值）与一条 CHECK（先 NOT VALID，982 核对），不改现有数据；不加操作编号类型（改房型照旧走版本号 + 房型的咨询锁）。
-- 风险已知：只加列；旧版本的代码不读这一列，回滚前后房态页签与升级前一样。
-- 回滚：先 docs/rollback/982_room_category_group_validate.down.sql，再 docs/rollback/981_room_category_group.down.sql。

ALTER TABLE room_categories ADD COLUMN group_name text NOT NULL DEFAULT '';
ALTER TABLE room_categories ADD CONSTRAINT room_categories_group_name_check CHECK (char_length(group_name) <= 12 AND group_name = btrim(group_name)) NOT VALID;

COMMENT ON COLUMN room_categories.group_name IS '大类（如 按摩房；按摩中式房、按摩泰式房都写 按摩房）：房态页上同一个大类的房型合成一个页签；空着 = 自己就是一个大类';
COMMENT ON COLUMN room_categories.crm_module IS '板块（房型台账「CRM模块」那一列，后台房型里也能改）：康美养生 / 休闲娱乐 照写的分；空着或别的（旧默认 房态中心）按「按部门划分」的业态分';
