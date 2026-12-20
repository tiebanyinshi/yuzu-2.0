-- yuzu:no-transaction
-- 1002_room_fee_line_category.sql 的外键与 CHECK 校验（新列旧行都为空，校验只扫一遍明细表）。
-- 风险已知：已有明细的两列都为空，外键与 CHECK 都成立，VALIDATE 不会失败。
-- 回滚：docs/rollback/1003_room_fee_line_category_validate.down.sql。

ALTER TABLE bill_lines VALIDATE CONSTRAINT bill_lines_room_category_id_fkey;
ALTER TABLE bill_lines VALIDATE CONSTRAINT bill_lines_room_category_check;
