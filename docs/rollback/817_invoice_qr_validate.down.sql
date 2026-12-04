-- 回滚 817_invoice_qr_validate.sql（8.3.35）：删掉开票二维码令牌的唯一索引（约束随 816 的回滚一起删）；先回滚它，再回滚 816。
DROP INDEX IF EXISTS checkouts_invoice_qr_token_uq;
DELETE FROM schema_migrations WHERE version = '817_invoice_qr_validate.sql';
