-- 回滚 984_price_replace_rooms.sql：去掉价目表数据集的「以新表为准导入了房间价格」。已经停用的房间照旧停用（不改数据），要用的在「房态房型」里改回在用。
ALTER TABLE price_catalog_sets DROP COLUMN IF EXISTS replace_rooms;
DELETE FROM schema_migrations WHERE version = '984_price_replace_rooms.sql';
