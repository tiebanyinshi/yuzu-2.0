-- 回滚 910_room_type_import.sql（房型台账导入第二批）：删导入记录表、空间与房型上新加的列。
-- 已经导入过的：房间按房号直接指定的房型、几人房、房型的收费参考等会一起丢掉（房间与房型本身留着，房态中心退回按业态归房型）。
DROP TABLE IF EXISTS room_type_imports;
ALTER TABLE spaces DROP CONSTRAINT IF EXISTS spaces_room_kind_check, DROP CONSTRAINT IF EXISTS spaces_room_category_id_fkey;
DROP INDEX IF EXISTS spaces_room_category_id_fk_idx;
ALTER TABLE spaces DROP COLUMN IF EXISTS room_category_id, DROP COLUMN IF EXISTS room_kind;
ALTER TABLE room_categories DROP CONSTRAINT IF EXISTS room_categories_import_text_check;
ALTER TABLE room_categories DROP COLUMN IF EXISTS fee_ref, DROP COLUMN IF EXISTS fee_note, DROP COLUMN IF EXISTS area, DROP COLUMN IF EXISTS crm_module, DROP COLUMN IF EXISTS other_note;
DELETE FROM schema_migrations WHERE version = '910_room_type_import.sql';
