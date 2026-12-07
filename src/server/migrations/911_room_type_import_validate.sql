-- yuzu:no-transaction
-- 房型台账导入第二批接 910：外键与两条 CHECK 单独 VALIDATE（不在事务里跑：910 先提交；校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束，不改数据。回滚：docs/rollback/911_room_type_import_validate.down.sql。
ALTER TABLE room_categories VALIDATE CONSTRAINT room_categories_import_text_check;
ALTER TABLE spaces VALIDATE CONSTRAINT spaces_room_category_id_fkey;
ALTER TABLE spaces VALIDATE CONSTRAINT spaces_room_kind_check;
