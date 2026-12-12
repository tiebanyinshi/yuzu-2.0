-- yuzu:no-transaction
-- 847_kitchen_part_hold.sql 的 CHECK 校验：已有的子项单 hold 都是默认的 false，校验不会失败（子项单只有每天的单量，扫一遍很快）。
-- 风险已知：只校验，不改数据。
-- 回滚：docs/rollback/848_kitchen_part_hold_validate.down.sql。

ALTER TABLE kitchen_item_parts VALIDATE CONSTRAINT kitchen_item_parts_hold_check;
