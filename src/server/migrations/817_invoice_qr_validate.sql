-- yuzu:no-transaction
-- 8.3.35 接 816：开票二维码令牌的格式约束、开票申请来源的约束单独 VALIDATE，再建令牌的唯一索引（扫码按令牌找结账单）
-- （不在事务里跑：816 那一批先提交、放掉加约束的强锁；校验只拿 SHARE UPDATE EXCLUSIVE）。索引不用 CONCURRENTLY：升级用例整份执行迁移文件，
-- 一份里有多句的 CONCURRENTLY 会失败；是部分索引、已有的结账单都是空，建索引时写入只等一瞬间（同 801 的说明）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束、建索引，不改数据。回滚：docs/rollback/817_invoice_qr_validate.down.sql。
ALTER TABLE checkouts VALIDATE CONSTRAINT checkouts_invoice_qr_token_chk;
ALTER TABLE invoice_requests VALIDATE CONSTRAINT invoice_requests_requested_via_chk;
CREATE UNIQUE INDEX IF NOT EXISTS checkouts_invoice_qr_token_uq ON checkouts (invoice_qr_token) WHERE invoice_qr_token IS NOT NULL;
