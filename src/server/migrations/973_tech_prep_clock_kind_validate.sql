-- yuzu:no-transaction
-- 972_tech_prep_clock_kind.sql 的 CHECK 校验（新列全是空，校验很快）。
-- 风险已知：新列没有旧数据，VALIDATE 不会失败。
-- 回滚：docs/rollback/973_tech_prep_clock_kind_validate.down.sql。

ALTER TABLE service_items VALIDATE CONSTRAINT service_items_clock_kind_check;
ALTER TABLE service_items VALIDATE CONSTRAINT service_items_prep_minutes_check;
