-- yuzu:no-transaction
-- 845_room_set_meals.sql 的外键与 CHECK 校验（新表没有旧数据，校验很快）。
-- 风险已知：新表没有旧数据，VALIDATE 不会失败。
-- 回滚：docs/rollback/846_room_set_meals_validate.down.sql。

ALTER TABLE room_set_meals VALIDATE CONSTRAINT room_set_meals_item_id_fkey;
ALTER TABLE room_set_meals VALIDATE CONSTRAINT room_set_meals_updated_by_fkey;
ALTER TABLE room_set_meals VALIDATE CONSTRAINT room_set_meals_guests_check;
