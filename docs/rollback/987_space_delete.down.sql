-- 回滚 987_space_delete.sql：去掉空间与房型的删除标记、恢复触发器，房型名的唯一索引改回不分删没删。
-- 删掉的空间与房型回滚以后变成「停用」（照样留在台账里，能再启用）；删掉的房型里有与别的房型重名的时中止：先把其中一个改名再回滚。
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM room_categories GROUP BY store_id, lower(btrim(name)) HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION '删掉的房型与现有房型重名，回滚前请先把其中一个改名';
  END IF;
END $$;
DROP INDEX room_categories_name_uq;
CREATE UNIQUE INDEX room_categories_name_uq ON room_categories (store_id, lower(btrim(name)));
ALTER TABLE room_categories DROP CONSTRAINT room_categories_deleted_check;
ALTER TABLE room_categories DROP CONSTRAINT room_categories_deleted_by_fkey;
DROP INDEX room_categories_deleted_by_fk_idx;
ALTER TABLE room_categories DROP COLUMN deleted_by, DROP COLUMN deleted_at;
DROP TRIGGER spaces_undelete ON spaces;
DROP FUNCTION yuzu_space_undelete();
ALTER TABLE spaces DROP CONSTRAINT spaces_deleted_check;
ALTER TABLE spaces DROP CONSTRAINT spaces_deleted_by_fkey;
DROP INDEX spaces_deleted_by_fk_idx;
ALTER TABLE spaces DROP COLUMN deleted_by, DROP COLUMN deleted_at;
COMMENT ON COLUMN room_type_imports.removed_types IS NULL;
COMMENT ON COLUMN room_type_imports.removed_rooms IS NULL;
DELETE FROM schema_migrations WHERE version = '987_space_delete.sql';
