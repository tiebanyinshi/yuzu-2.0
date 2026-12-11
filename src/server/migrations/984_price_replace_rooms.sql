-- 价目表「房间价格」（店主 2026-12-11，设计见 docs/CRM_ROOM_FLOW.md 第 28、29 节）：
-- 1. 以新表为准导入时，切换生效把表里没有的房间停用（「导入的时候如果是覆盖需要把这些没有的去掉」）：数据集记下这份是不是以新表为准导进了「房间价格」。
-- 2. 房间价格换成与房型台账同一个版式（房型、总数、收费参考、费用备注、区域、CRM模块、房间备注、其他备注，「房间价格新模版按我这个来」）：
--    条目记下这一行的区域、CRM模块与房间备注原文，切换生效按区域分大类、按房间备注记几人间，导出照原样写回。
-- 只加列（常量默认值，不重写表）；没有 CHECK、外键（长度在应用里校验），没有 validate 那一份；不加操作编号类型。
-- 风险已知：不改现有数据；升级前的数据集都是 false、条目这三列都是空，切换生效照旧只加不减、照旧按名字认房型。
-- 回滚：docs/rollback/984_price_replace_rooms.down.sql。

ALTER TABLE price_catalog_sets ADD COLUMN replace_rooms boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN price_catalog_sets.replace_rooms IS '以新表为准导入了「房间价格」（整份或只导房间价格、方式是覆盖）：这份切换生效时，表里写到的房型大类里、表里没有的房间停用（客房、大厅类与有人用着的不停用），不删';

ALTER TABLE price_catalog_entries ADD COLUMN room_area text NOT NULL DEFAULT '';
ALTER TABLE price_catalog_entries ADD COLUMN room_module text NOT NULL DEFAULT '';
ALTER TABLE price_catalog_entries ADD COLUMN room_note text NOT NULL DEFAULT '';
COMMENT ON COLUMN price_catalog_entries.room_area IS '房间价格新版式的「区域」（如 SPA、按摩区，最多 8 字）：切换生效时同一区域的房型归一个大类；别的表、原来版式的为空';
COMMENT ON COLUMN price_catalog_entries.room_module IS '房间价格新版式的「CRM模块」（房态中心 / 康美养生 / 休闲娱乐，最多 12 字）：切换生效写进房型的板块；为空不改';
COMMENT ON COLUMN price_catalog_entries.room_note IS '房间价格新版式的「房间备注」原文（「单人间：S301，S302（2间）」一行一种）：切换生效按它记每间几人间，导出照原样写回';
