-- yuzu:no-transaction
-- 1203_sourcing_quote_images.sql 的 CHECK 校验（新列都是默认的空，校验很快）。已做过的再跑一遍什么也不做。
-- 风险已知：新列没有旧数据，VALIDATE 不会失败。
-- 回滚：docs/rollback/1204_sourcing_quote_images_validate.down.sql。

ALTER TABLE sourcing_quotes VALIDATE CONSTRAINT sourcing_quotes_image_ids_check;
