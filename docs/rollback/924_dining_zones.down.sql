-- 回滚 924_dining_zones.sql（菜单配置第 2 批：分区列表与自助开关）。先停服务、先备份；只在回到 923 及以前的版本时执行。
-- 旧版本的自助餐区存在电子菜单设置（emenu_rules 的 buffetEnabled、buffetAreas）里：先把现在开了自助的分区写回去，再删分区表。
-- 桌台的区域（dining_tables.area）、区域打印机在分区改名时已经一起改过，旧版本照常用；在分区列表里新加、还没有桌的分区回滚后不再出现。
-- 第二家店没单独设过电子菜单设置的（没有 store_settings 那一行），跟本店那一份走：两家店的自助餐区不同时，回滚后以本店的为准。
BEGIN;
UPDATE settings st
SET value = st.value || jsonb_build_object(
  'buffetEnabled', true,
  'buffetAreas', coalesce((SELECT jsonb_agg(z.name ORDER BY z.sort_order, z.id) FROM dining_zones z WHERE z.store_id = 1 AND z.buffet AND z.active), '[]'::jsonb)
)
WHERE st.key = 'emenu_rules' AND jsonb_typeof(st.value) = 'object';

UPDATE store_settings ss
SET value = ss.value || jsonb_build_object(
  'buffetEnabled', true,
  'buffetAreas', coalesce((SELECT jsonb_agg(z.name ORDER BY z.sort_order, z.id) FROM dining_zones z WHERE z.store_id = ss.store_id AND z.buffet AND z.active), '[]'::jsonb)
)
WHERE ss.key = 'emenu_rules' AND jsonb_typeof(ss.value) = 'object';

DROP TABLE dining_zones;
DELETE FROM schema_migrations WHERE version = '924_dining_zones.sql';
COMMIT;
