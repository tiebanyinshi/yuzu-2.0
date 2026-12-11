-- 物料「全部覆盖」同一个文件允许再写一次（店主 2026-12-11「全部覆盖允许再写一次，多确认一次就行」，docs/ERP_SUPPLY_1209.md 第 18 节，ES36）：
-- 导入记录加「第几次重写」repeat_no：第一次写是 0，同一个文件再按「全部覆盖」写一次记 1、2……；别的导入（供应商、期初未付、物料追加、商城 SKU）照旧一个文件只写一次。
-- 唯一约束 (kind, file_sha256) 换成 (kind, file_sha256, repeat_no)；CHECK 只许 materials_replace 大于 0（先 NOT VALID，667 校验）。
-- 风险已知：只加列（常量默认值，不重写表，旧行都是 0）与换唯一约束（先建新的再删旧的；旧行 repeat_no 都是 0，新约束与旧的拦的一样，建得起来）；
--   erp_imports 只追加（触发器拦 UPDATE / DELETE），这里不改已有行；导入记录很少，建唯一索引的锁很短。
-- 回滚：先 docs/rollback/667_material_import_repeat_validate.down.sql 再 docs/rollback/666_material_import_repeat.down.sql。

ALTER TABLE erp_imports ADD COLUMN repeat_no integer NOT NULL DEFAULT 0;
ALTER TABLE erp_imports ADD CONSTRAINT erp_imports_repeat_no_check CHECK (repeat_no = 0 OR (repeat_no > 0 AND kind = 'materials_replace')) NOT VALID;
ALTER TABLE erp_imports ADD CONSTRAINT erp_imports_kind_file_sha256_repeat_key UNIQUE (kind, file_sha256, repeat_no);
ALTER TABLE erp_imports DROP CONSTRAINT erp_imports_kind_file_sha256_key;
COMMENT ON COLUMN erp_imports.repeat_no IS '同一个文件第几次重写：第一次写是 0；物料「全部覆盖」（materials_replace）页面多确认一次可以再写同一个文件，记 1、2……（店主 2026-12-11）；别的导入只写一次、都是 0';
