-- yuzu:no-transaction
-- 部门入库接 1114：约束单独 VALIDATE（不在事务里跑：1114 先提交；校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束，不改数据（新表是空的，新列都是空的，原有约束只放宽）。回滚：docs/rollback/1115_dept_inbound_validate.down.sql。
ALTER TABLE dept_inbounds VALIDATE CONSTRAINT dept_inbounds_store_fkey;
ALTER TABLE dept_inbounds VALIDATE CONSTRAINT dept_inbounds_department_fkey;
ALTER TABLE dept_inbounds VALIDATE CONSTRAINT dept_inbounds_warehouse_fkey;
ALTER TABLE dept_inbounds VALIDATE CONSTRAINT dept_inbounds_supplier_fkey;
ALTER TABLE dept_inbounds VALIDATE CONSTRAINT dept_inbounds_po_fkey;
ALTER TABLE dept_inbounds VALIDATE CONSTRAINT dept_inbounds_created_by_fkey;
ALTER TABLE dept_inbounds VALIDATE CONSTRAINT dept_inbounds_handled_by_fkey;
ALTER TABLE dept_inbounds VALIDATE CONSTRAINT dept_inbounds_kind_check;
ALTER TABLE dept_inbounds VALIDATE CONSTRAINT dept_inbounds_status_check;
ALTER TABLE dept_inbounds VALIDATE CONSTRAINT dept_inbounds_handled_check;
ALTER TABLE dept_inbounds VALIDATE CONSTRAINT dept_inbounds_text_check;
ALTER TABLE dept_inbound_lines VALIDATE CONSTRAINT dept_inbound_lines_inbound_fkey;
ALTER TABLE dept_inbound_lines VALIDATE CONSTRAINT dept_inbound_lines_material_fkey;
ALTER TABLE dept_inbound_lines VALIDATE CONSTRAINT dept_inbound_lines_po_line_fkey;
ALTER TABLE dept_inbound_lines VALIDATE CONSTRAINT dept_inbound_lines_linked_by_fkey;
ALTER TABLE dept_inbound_lines VALIDATE CONSTRAINT dept_inbound_lines_item_check;
ALTER TABLE dept_inbound_lines VALIDATE CONSTRAINT dept_inbound_lines_qty_check;
ALTER TABLE dept_inbound_photos VALIDATE CONSTRAINT dept_inbound_photos_inbound_fkey;
ALTER TABLE dept_inbound_photos VALIDATE CONSTRAINT dept_inbound_photos_image_fkey;
ALTER TABLE inv_docs VALIDATE CONSTRAINT inv_docs_dept_inbound_fkey;
ALTER TABLE inv_docs VALIDATE CONSTRAINT inv_docs_dept_inbound_kind_check;
ALTER TABLE inv_docs VALIDATE CONSTRAINT inv_docs_check;
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
