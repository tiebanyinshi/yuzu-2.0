-- 空间台账「删除」（店主 2026-12-12，设计见 docs/CRM_ROOM_FLOW.md 第 46 节）：
--   房型台账导入选「以新表为准」时，表里没有的房间、房型直接删掉；停用的房间（空间）与房型能多选删除。
--   空间挂着历史单据、钟单、房间事件（几十张表的外键），032 的触发器也不许物理删除；这里的「删除」= 从台账拿掉：
--   记下删除时刻与经办人，空间台账、房态房型、停用列表都不再列；历史单据、报表照旧按空间编号显示原房号。
--   · spaces 加 deleted_at、deleted_by：删了的一定是停用的（CHECK）；以后导入房型台账写到同一个房号时按原来那一间恢复——
--     任何一条路径把删了的空间改回在用，触发器顺手清掉删除标记（spaces_undelete），不用在每条启用的路径里各写一遍；
--   · room_categories 加 deleted_at、deleted_by：删了的一定是停用的（CHECK）；删了的房型不再恢复，名字可以给新房型用——
--     房型名的唯一索引改成只管没删的（同名索引重建，代码里按索引名认「重名」的不用改）。
-- 只加列（可空、不重写表）、加触发器、重建一个小表上的唯一索引；不改现有数据，不加操作编号类型（批量删除带版本号，与批量设几人间同）。
-- 外键、CHECK 先 NOT VALID，988 再 VALIDATE；外键各建索引。
-- 风险已知：只加可空列与约束，现有的行 deleted_at 都是空，CHECK 成立；房型名唯一索引放宽成只管没删的，现有的行都没删、照旧唯一。
-- 回滚：先 docs/rollback/988_space_delete_validate.down.sql，再 docs/rollback/987_space_delete.down.sql。

ALTER TABLE spaces ADD COLUMN deleted_at timestamptz;
ALTER TABLE spaces ADD COLUMN deleted_by bigint;
ALTER TABLE spaces ADD CONSTRAINT spaces_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE spaces ADD CONSTRAINT spaces_deleted_check CHECK ((deleted_at IS NULL) = (deleted_by IS NULL) AND (deleted_at IS NULL OR NOT active)) NOT VALID;
CREATE INDEX spaces_deleted_by_fk_idx ON spaces (deleted_by) WHERE deleted_by IS NOT NULL;
COMMENT ON COLUMN spaces.deleted_at IS '从台账删除的时刻（店主 2026-12-12）：删了的一定停用，台账、房态房型、停用列表都不列；历史单据照旧。改回在用时触发器清掉（导入写到同一个房号时恢复）';
COMMENT ON COLUMN spaces.deleted_by IS '谁删的（与 deleted_at 同有同无）';

CREATE FUNCTION yuzu_space_undelete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.deleted_at := NULL;
  NEW.deleted_by := NULL;
  RETURN NEW;
END $$;
COMMENT ON FUNCTION yuzu_space_undelete() IS '删了的空间被改回在用（房型台账导入写到同一个房号等）时清掉删除标记（987）';
CREATE TRIGGER spaces_undelete BEFORE UPDATE ON spaces
  FOR EACH ROW WHEN (NEW.active AND NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION yuzu_space_undelete();

ALTER TABLE room_categories ADD COLUMN deleted_at timestamptz;
ALTER TABLE room_categories ADD COLUMN deleted_by bigint;
ALTER TABLE room_categories ADD CONSTRAINT room_categories_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_categories ADD CONSTRAINT room_categories_deleted_check CHECK ((deleted_at IS NULL) = (deleted_by IS NULL) AND (deleted_at IS NULL OR NOT active)) NOT VALID;
CREATE INDEX room_categories_deleted_by_fk_idx ON room_categories (deleted_by) WHERE deleted_by IS NOT NULL;
COMMENT ON COLUMN room_categories.deleted_at IS '从台账删除的时刻（店主 2026-12-12）：删了的一定停用、不再恢复，后台不列，名字可以给新房型用';
COMMENT ON COLUMN room_categories.deleted_by IS '谁删的（与 deleted_at 同有同无）';

DROP INDEX room_categories_name_uq;
CREATE UNIQUE INDEX room_categories_name_uq ON room_categories (store_id, lower(btrim(name))) WHERE deleted_at IS NULL;

COMMENT ON COLUMN room_type_imports.removed_types IS '「只用导入的房型」去掉的房型数：987 起是删掉（从台账拿掉），之前是停用';
COMMENT ON COLUMN room_type_imports.removed_rooms IS '「只用导入的房型」去掉的房间数：987 起是删掉（从台账拿掉），之前是停用';
