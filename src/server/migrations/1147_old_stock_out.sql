-- 旧货出库（店主 2026-12-26「一样的还需要一样旧货出库，包括批量导入」「进货领用都录」，设计见 docs/OLD_STOCK.md 第 3 节）：
--   ① 旧货出库生成的部门领料单也记 inv_docs.old_stock_id：原来的约束只许总仓的初始库存单，放宽到「领到部门小仓的领料单」；
--   ② 操作编号加一类 old_stock_out（在当时的约束上追加，不照旧名单重建）。
-- 新约束先 NOT VALID，1148 再 VALIDATE。
-- 风险已知：只换一条约束、加一类操作编号，不改任何已有数据；原约束更严，已有的行都满足新约束。
-- 回滚：先 docs/rollback/1148_old_stock_out_validate.down.sql，再 docs/rollback/1147_old_stock_out.down.sql。

ALTER TABLE inv_docs DROP CONSTRAINT inv_docs_old_stock_kind_check;
ALTER TABLE inv_docs ADD CONSTRAINT inv_docs_old_stock_kind_check
  CHECK (old_stock_id IS NULL OR (doc_type = 'opening' AND warehouse_id = 1) OR (doc_type = 'issue' AND warehouse_id IS NOT NULL AND warehouse_id <> 1)) NOT VALID;
COMMENT ON COLUMN inv_docs.old_stock_id IS '旧货入库生成的初始库存单（只进总仓，已有库存的物料也能加）、旧货出库生成的部门领料单；库管确认即生效，领料单不用部门签收';
COMMENT ON TABLE old_stock_imports IS '旧货入库、旧货出库（临时入口）：库管每次确认一行，只追加；只记数量，不记货款。是入是出看它生成的单据';
COMMENT ON COLUMN old_stock_imports.row_count IS '这次录了几行';
COMMENT ON COLUMN old_stock_imports.new_count IS '其中系统里没有、自动新建的几样；旧货出库不新建，是 0';
COMMENT ON COLUMN old_stock_imports.doc_count IS '生成了几张单：入库一天一张，出库一天一个部门一张，每张最多 100 行';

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
    IF position('''old_stock_out''' IN expression) = 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type = ''old_stock_out'') NOT VALID', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
