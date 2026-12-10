-- 回滚 983_space_recode.sql：换回 032 的 yuzu_space_guard()（空间编码一律不能改）。已经改过的房号照旧是新的（不改数据），旧房号留在别名里。
CREATE OR REPLACE FUNCTION yuzu_space_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  zone_floor bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '空间不能删除，不用了请停用' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.code IS DISTINCT FROM OLD.code THEN
    RAISE EXCEPTION '空间编码建好后不能改' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.zone_id IS NOT NULL THEN
    SELECT floor_id INTO zone_floor FROM zones WHERE id = NEW.zone_id;
    IF zone_floor IS DISTINCT FROM NEW.floor_id THEN
      RAISE EXCEPTION '空间的区域要在同一层' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
COMMENT ON FUNCTION yuzu_space_guard() IS NULL;
DELETE FROM schema_migrations WHERE version = '983_space_recode.sql';
