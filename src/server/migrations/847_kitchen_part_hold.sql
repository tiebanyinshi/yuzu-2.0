-- 餐饮菜单与包房套餐第 3 批（店主 2026-12-12 Word《餐饮菜单、包房套餐功能开发需求》第 6 条，RS4，docs/DINING_ROOM_SETS.md 第 5 节）：
-- 包房套餐逐道出品、拆分等叫。包房套餐下单时套餐里每道菜各一张子项单（kitchen_item_parts，split 为真，与套餐同一个档口的也单独出，
-- 下单时写定，以后套餐不再是包房套餐也照下单时的出）；这里给子项单加等叫 hold：先不做，等服务员点「起菜」。
-- 只在单独出的（split）、待做的子项单上有；退菜时随套餐一起改已退（已退的照留着当时的标记）。整套等叫照旧在出品单 kitchen_items.hold，两样各管各的。
-- 子项单原来的保护触发器（197）不管这一列：等叫 / 起菜只改这一列。
-- CHECK 先 NOT VALID，848 再 VALIDATE。
-- 风险已知：加一列带常量默认值（不重写表）、一条 CHECK；不改现有数据（已有的子项单都是 false）。
-- 回滚：先 docs/rollback/848_kitchen_part_hold_validate.down.sql，再 docs/rollback/847_kitchen_part_hold.down.sql。

ALTER TABLE kitchen_item_parts ADD COLUMN hold boolean NOT NULL DEFAULT false;
ALTER TABLE kitchen_item_parts ADD CONSTRAINT kitchen_item_parts_hold_check CHECK (NOT hold OR (split AND status IN ('queued', 'cancelled'))) NOT VALID;
COMMENT ON COLUMN kitchen_item_parts.hold IS '包房套餐拆分等叫（店主 2026-12-12，RS4）：这一道先不做，等服务员点「起菜」；只在单独出、待做的子项单上有（整套等叫在 kitchen_items.hold）';
