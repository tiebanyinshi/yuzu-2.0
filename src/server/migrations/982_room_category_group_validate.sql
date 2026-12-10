-- yuzu:no-transaction
-- 981_room_category_group.sql 的 CHECK 校验：已有的行 group_name 都是默认的空字符串，校验不会失败。
-- 风险已知：只核对一条 CHECK。
-- 回滚：docs/rollback/982_room_category_group_validate.down.sql。

ALTER TABLE room_categories VALIDATE CONSTRAINT room_categories_group_name_check;
