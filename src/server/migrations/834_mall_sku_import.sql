-- 8.3.60 采购商城 SKU 批量导入（店主 2026-12-05「采购商场板块里的SKU维护里也帮我增加批量导入功能」；docs/MALL_V8132.md 第 6 节）：
--   · 导入记录 erp_imports 的种类加 mall_skus（SKU 批量导入那一次的记录：建了哪些 SKU、是否提交审核、跳过与失败的行）；
--   · 操作编号与「确认作废」加业务类型 mall_sku_import（SKU 批量导入是采购做的，查回、作废照「采购管理」权限，不借物料导入的 erp_import）。
-- 三条约束都照 822、824 的写法读出当时的表达式再 OR 上，不照旧名单重建，免得覆盖别的迁移加的类型；先 NOT VALID，835（不在事务里）再 VALIDATE。
-- SKU 本身照旧建在 mall_skus（草稿或待审核），不加列。
-- 风险已知：只放宽三条约束，不改旧数据。回滚：docs/rollback/834_mall_sku_import.down.sql（先执行 835 的）。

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
  EXECUTE format('ALTER TABLE erp_imports ADD CONSTRAINT erp_imports_kind_check CHECK ((%s) OR kind IN (''mall_skus'')) NOT VALID', expression);
END $$;

DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression
      FROM pg_constraint
     WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NULL THEN
      RAISE EXCEPTION '找不到 %.%_op_type_check 约束', t, t;
    END IF;
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''mall_sku_import'')) NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;
COMMENT ON COLUMN erp_imports.result IS '物料导入（8.3.14 FR-04；8.3.60 加全部覆盖）的结果：方式、建了几样、更新与改编码几样、停用的物料、跳过（编码已存在）与失败的行号和原因、提醒；商城 SKU 批量导入（8.3.60）的结果：建了哪些 SKU、是否提交审核、跳过与失败的行、提醒；别的导入为空';
