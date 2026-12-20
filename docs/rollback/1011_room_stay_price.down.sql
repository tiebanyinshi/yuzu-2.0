-- 回滚 1011_room_stay_price.sql：去掉入住单的价格表快照一列。
-- 已经有带快照的入住单时中止：去掉以后钟点房算不了；先在 5e-3c 回退的版本上退房并确认历史行不用再算，再回滚。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM room_stays WHERE price IS NOT NULL) THEN
    RAISE EXCEPTION '已经有按价格表入住的客房，不能回滚';
  END IF;
END $$;
ALTER TABLE room_stays DROP COLUMN IF EXISTS price;
DELETE FROM schema_migrations WHERE version = '1011_room_stay_price.sql';
