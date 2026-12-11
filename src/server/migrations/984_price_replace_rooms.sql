-- 价目表「房间价格」以新表为准导入时，切换生效把表里没有的房间停用（店主 2026-12-11：「导入的时候如果是覆盖需要把这些没有的去掉」，
-- 设计见 docs/CRM_ROOM_FLOW.md 第 28 节）：价目表数据集记下这份是不是以新表为准导进了「房间价格」（整份或只导房间价格、方式是覆盖）。
-- 只加一列（常量默认值，不重写表）；没有 CHECK、外键，没有 validate 那一份；不加操作编号类型。
-- 风险已知：不改现有数据；升级前的数据集都是 false，切换生效照旧只加不减。
-- 回滚：docs/rollback/984_price_replace_rooms.down.sql。

ALTER TABLE price_catalog_sets ADD COLUMN replace_rooms boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN price_catalog_sets.replace_rooms IS '以新表为准导入了「房间价格」（整份或只导房间价格、方式是覆盖）：这份切换生效时，表里写到的房型大类里、表里没有的房间停用（客房、大厅类与有人用着的不停用），不删';
