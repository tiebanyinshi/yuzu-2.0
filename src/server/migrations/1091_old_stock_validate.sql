-- yuzu:no-transaction
-- 1090_old_stock.sql 的外键与 CHECK 校验（新表没有旧数据；materials、inv_docs 的新列全为空或默认值，现有数据照旧满足）。
-- 风险已知：VALIDATE 只取 SHARE UPDATE EXCLUSIVE 锁，不挡读写；只读一遍 materials、inv_docs、idempotency_keys、op_fences。
-- 回滚：docs/rollback/1091_old_stock_validate.down.sql。

ALTER TABLE old_stock_imports VALIDATE CONSTRAINT old_stock_imports_store_id_fkey;
ALTER TABLE old_stock_imports VALIDATE CONSTRAINT old_stock_imports_created_by_fkey;
ALTER TABLE old_stock_imports VALIDATE CONSTRAINT old_stock_imports_file_name_check;
ALTER TABLE old_stock_imports VALIDATE CONSTRAINT old_stock_imports_count_check;

ALTER TABLE material_merges VALIDATE CONSTRAINT material_merges_store_id_fkey;
ALTER TABLE material_merges VALIDATE CONSTRAINT material_merges_from_id_fkey;
ALTER TABLE material_merges VALIDATE CONSTRAINT material_merges_into_id_fkey;
ALTER TABLE material_merges VALIDATE CONSTRAINT material_merges_created_by_fkey;
ALTER TABLE material_merges VALIDATE CONSTRAINT material_merges_check;

ALTER TABLE materials VALIDATE CONSTRAINT materials_old_stock_id_fkey;
ALTER TABLE materials VALIDATE CONSTRAINT materials_merged_into_id_fkey;
ALTER TABLE materials VALIDATE CONSTRAINT materials_info_pending_check;
ALTER TABLE materials VALIDATE CONSTRAINT materials_old_stock_key_check;
ALTER TABLE materials VALIDATE CONSTRAINT materials_merged_check;

ALTER TABLE inv_docs VALIDATE CONSTRAINT inv_docs_old_stock_id_fkey;
ALTER TABLE inv_docs VALIDATE CONSTRAINT inv_docs_material_merge_id_fkey;
ALTER TABLE inv_docs VALIDATE CONSTRAINT inv_docs_old_stock_kind_check;
ALTER TABLE inv_docs VALIDATE CONSTRAINT inv_docs_material_merge_kind_check;

ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
