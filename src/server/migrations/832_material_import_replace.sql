-- 8.3.60 物料导入「全部覆盖」（店主 2026-12-05「可选择是否全部覆盖原本所有物品信息，也就是只保留我新导入商品信息」；docs/ERP_V11.md 第 4.3 节）：
--   · 导入记录 erp_imports 的种类加 materials_replace（全部覆盖那一次的记录；同一个文件「追加」导过以后还能再「全部覆盖」一次，
--     原来的 (kind, file_sha256) 唯一约束不用动）。照 824 的写法读出当时的表达式再 OR 上，不照旧名单重建，免得覆盖别的迁移加的种类；
--     先 NOT VALID，833（不在事务里）再 VALIDATE。
--   · 全部覆盖停用的物料只改 materials.active（原有的列），不删物料、不碰库存流水；不加操作编号类型（照旧 erp_import）。
-- 风险已知：只放宽一条约束，不改旧数据。回滚：docs/rollback/832_material_import_replace.down.sql（先执行 833 的）。

DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression
    FROM pg_constraint
   WHERE conrelid = 'erp_imports'::regclass AND conname = 'erp_imports_kind_check';
  IF expression IS NULL THEN
    RAISE EXCEPTION '找不到 erp_imports.erp_imports_kind_check 约束';
  END IF;
  ALTER TABLE erp_imports DROP CONSTRAINT erp_imports_kind_check;
  EXECUTE format('ALTER TABLE erp_imports ADD CONSTRAINT erp_imports_kind_check CHECK ((%s) OR kind IN (''materials_replace'')) NOT VALID', expression);
END $$;
COMMENT ON COLUMN erp_imports.result IS '物料导入（8.3.14 FR-04；8.3.60 加全部覆盖）的结果：方式、建了几样、更新与改编码几样、停用的物料、跳过（编码已存在）与失败的行号和原因、提醒；别的导入为空';
