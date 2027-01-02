-- yuzu:no-transaction
-- 1207_dish_spec.sql 的 CHECK 校验（新列都是默认的空，校验很快）。已做过的再跑一遍什么也不做。
-- 风险已知：新列没有旧数据，VALIDATE 不会失败。
-- 回滚：docs/rollback/1208_dish_spec_validate.down.sql。

ALTER TABLE service_items VALIDATE CONSTRAINT service_items_dish_spec_check;
