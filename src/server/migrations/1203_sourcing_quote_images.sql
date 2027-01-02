-- 采购登记的报价可以附报价截图（店主 2027-01-02，JD6，docs/ERP_PURCHASING.md 第 6 节）：定标数家数时只数供应商在报价链接里报的、
-- 和附了截图的，不够的由负责人定标。截图照商城成交方案（520）的做法：图片本体在 erp_images（scope = quote），这里只记编号。
-- 只加一列、默认空，不改已有报价与询价单；已经定标的不重算。
-- CHECK 先 NOT VALID，1204 无事务 VALIDATE。
-- 回滚：先 docs/rollback/1204_sourcing_quote_images_validate.down.sql，再 docs/rollback/1203_sourcing_quote_images.down.sql。

ALTER TABLE sourcing_quotes ADD COLUMN image_ids bigint[] NOT NULL DEFAULT '{}';
ALTER TABLE sourcing_quotes ADD CONSTRAINT sourcing_quotes_image_ids_check CHECK (cardinality(image_ids) <= 9) NOT VALID;
COMMENT ON COLUMN sourcing_quotes.image_ids IS '报价截图（erp_images，scope = quote；只给看得到单价的人看）；供应商在链接里报的不用附，为空';
