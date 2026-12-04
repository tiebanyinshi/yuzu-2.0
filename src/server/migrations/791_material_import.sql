-- 8.3.14 ERP V1.1 FR-04 物料批量导入（店主 2026-12-02《ERP 模块开发需求文档 V1.1》）：
-- 导入记录 erp_imports 加一类 materials；物料记着是哪一次导入建的（import_id）；导入记录留一份结果（result：成功、跳过、失败的行与原因），
-- 事后在导入记录里还能查到失败的行号。导入记录只追加（原有的触发器照旧）。
-- 外键推迟到提交时核对：导入先建物料、最后才写导入记录（记录里要带上这次建了几样、跳过与失败的行），同一个事务里。
-- 风险已知：放宽 erp_imports.kind 的 CHECK（先 NOT VALID 再 VALIDATE，旧行都满足），加两个可空的列与一个外键索引，不改旧数据。
-- 回滚：docs/rollback/791_material_import.down.sql。

ALTER TABLE erp_imports DROP CONSTRAINT IF EXISTS erp_imports_kind_check;
ALTER TABLE erp_imports ADD CONSTRAINT erp_imports_kind_check CHECK (kind IN ('suppliers', 'opening_payables', 'materials')) NOT VALID;
ALTER TABLE erp_imports VALIDATE CONSTRAINT erp_imports_kind_check;
ALTER TABLE erp_imports ADD COLUMN result jsonb;
COMMENT ON COLUMN erp_imports.result IS '物料导入（8.3.14 FR-04）的结果：建了几样、跳过（编码已存在）与失败的行号和原因；别的导入为空';

ALTER TABLE materials ADD COLUMN import_id bigint;
ALTER TABLE materials ADD CONSTRAINT materials_import_id_fkey FOREIGN KEY (import_id) REFERENCES erp_imports (id) DEFERRABLE INITIALLY DEFERRED NOT VALID;
ALTER TABLE materials VALIDATE CONSTRAINT materials_import_id_fkey;
CREATE INDEX materials_import_id_idx ON materials (import_id);
COMMENT ON COLUMN materials.import_id IS '批量导入建的物料记着是哪一次导入（8.3.14 FR-04）；手工建的为空';
