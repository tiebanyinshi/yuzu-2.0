-- 回滚 816_invoice_qr.sql（8.3.35 结账单开票二维码；先执行 817_invoice_qr_validate.down.sql，单独执行这一份也一并撤掉 817）。
-- 先停服务、先备份；只在回到 8.3.34 时执行。
-- 会丢掉：结账单上的开票码令牌（已经打出去的小票上的码扫了打不开）、开票申请是谁申请的（客人扫码的那几张照旧在，申请人是系统账号）。
-- 回退前先把要留的原记录导出存好（测试会话 8.3.35 验收建议），再回到新版时按导出的写回：
--   \copy (SELECT id, checkout_no, invoice_qr_token FROM checkouts WHERE invoice_qr_token IS NOT NULL) TO 'checkouts_invoice_qr_token.csv' CSV HEADER
--   \copy (SELECT id, requested_via FROM invoice_requests WHERE requested_via = 'qr') TO 'invoice_requests_requested_via.csv' CSV HEADER
BEGIN;
DROP INDEX IF EXISTS checkouts_invoice_qr_token_uq;
ALTER TABLE checkouts DROP CONSTRAINT IF EXISTS checkouts_invoice_qr_token_chk;
ALTER TABLE checkouts DROP COLUMN IF EXISTS invoice_qr_token;
ALTER TABLE invoice_requests DROP CONSTRAINT IF EXISTS invoice_requests_requested_via_chk;
ALTER TABLE invoice_requests DROP COLUMN IF EXISTS requested_via;
DELETE FROM schema_migrations WHERE version IN ('816_invoice_qr.sql', '817_invoice_qr_validate.sql');
COMMIT;
