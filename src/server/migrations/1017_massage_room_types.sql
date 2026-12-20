-- 康美项目适用房型（docs/CRM_ROOM_FLOW.md）。风险已知：只加可空列，不回填，不修改已有项目、账单或房间。
-- 回滚见 docs/rollback/1017_massage_room_types.down.sql。
ALTER TABLE price_catalog_entries ADD COLUMN IF NOT EXISTS massage_room_types text[];
COMMENT ON COLUMN price_catalog_entries.massage_room_types IS '按摩及助浴价目表明确指定的适用房型（业态列表）。空值按板块匹配，草稿不影响现行安排';
ALTER TABLE service_items ADD COLUMN IF NOT EXISTS massage_room_types text[];
COMMENT ON COLUMN service_items.massage_room_types IS '价目表生效时同步的康美项目适用房型（业态列表）。空值按价目板块匹配，房间或房型白名单另外核对';
