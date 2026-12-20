-- 有已录入的项目限制时，禁止静默丢失。先保留原表及配置，核实恢复方案。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM price_catalog_entries WHERE massage_room_types IS NOT NULL)
     OR EXISTS (SELECT 1 FROM service_items WHERE massage_room_types IS NOT NULL) THEN
    RAISE EXCEPTION '已有明确的康美项目房型限制，不能直接回滚';
  END IF;
END $$;
ALTER TABLE service_items DROP COLUMN IF EXISTS massage_room_types;
ALTER TABLE price_catalog_entries DROP COLUMN IF EXISTS massage_room_types;
DELETE FROM schema_migrations WHERE version = '1017_massage_room_types.sql';
