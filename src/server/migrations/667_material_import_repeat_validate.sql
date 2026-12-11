-- yuzu:no-transaction
-- 666_material_import_repeat.sql 的 CHECK 校验：已有的行 repeat_no 都是默认的 0，校验不会失败。
-- 风险已知：只核对 CHECK。
-- 回滚：docs/rollback/667_material_import_repeat_validate.down.sql。

ALTER TABLE erp_imports VALIDATE CONSTRAINT erp_imports_repeat_no_check;
