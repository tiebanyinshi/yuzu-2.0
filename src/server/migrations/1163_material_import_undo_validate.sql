-- yuzu:no-transaction
-- 1162_material_import_undo.sql 的外键与 CHECK 校验（新表，没有旧行）。
-- 风险已知：VALIDATE 只取 SHARE UPDATE EXCLUSIVE 锁，不挡读写；两张表刚建、是空的。
-- 回滚：docs/rollback/1163_material_import_undo_validate.down.sql。

ALTER TABLE material_import_snapshots VALIDATE CONSTRAINT material_import_snapshots_import_id_fkey;
ALTER TABLE material_import_snapshots VALIDATE CONSTRAINT material_import_snapshots_rows_check;
ALTER TABLE material_import_reverts VALIDATE CONSTRAINT material_import_reverts_import_id_fkey;
ALTER TABLE material_import_reverts VALIDATE CONSTRAINT material_import_reverts_created_by_fkey;
