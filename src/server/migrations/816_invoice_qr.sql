-- 8.3.35 结账单开票二维码（店主 2026-12-03《发卡台与收银台优化 PRD》I20、D5；docs/CASHIER_V8326.md 第 23 节）：
--   · 结账单加 invoice_qr_token：开票二维码的令牌（32 位十六进制，不可猜），打在结账小票上，客人扫码填抬头、申请开票、看进度；
--     只给以后的结账单默认生成（先加列、再设默认值，已有的结账单不重写、不补，打出来没有开票码）；
--   · 开票申请加 requested_via：staff 前台、财务在系统里申请 / qr 客人扫结账单上的码自己申请（requested_by 记系统账号）。
-- 令牌的唯一索引与格式约束在 817（不在事务里）建、VALIDATE。
-- 风险已知：两张表各加一列——checkouts 先加没有默认值的列、再设默认值（不重写表，已有的行是空）；invoice_requests 加带常量默认值的列（PG 11 起不重写表）。
-- 回滚：docs/rollback/816_invoice_qr.down.sql（先执行 817 的）。

ALTER TABLE checkouts ADD COLUMN IF NOT EXISTS invoice_qr_token text;
ALTER TABLE checkouts ALTER COLUMN invoice_qr_token SET DEFAULT replace(gen_random_uuid()::text, '-', '');
COMMENT ON COLUMN checkouts.invoice_qr_token IS '开票二维码的令牌（8.3.35 I20）：32 位十六进制，结账时生成；打在结账小票上，客人扫码申请开票。8.3.35 以前的结账单为空（不出开票码）';
ALTER TABLE checkouts ADD CONSTRAINT checkouts_invoice_qr_token_chk CHECK (invoice_qr_token IS NULL OR invoice_qr_token ~ '^[0-9a-f]{32}$') NOT VALID;

ALTER TABLE invoice_requests ADD COLUMN IF NOT EXISTS requested_via text NOT NULL DEFAULT 'staff';
ALTER TABLE invoice_requests ADD CONSTRAINT invoice_requests_requested_via_chk CHECK (requested_via IN ('staff', 'qr')) NOT VALID;
COMMENT ON COLUMN invoice_requests.requested_via IS '谁申请的（8.3.35 I20）：staff 前台、财务在系统里申请 / qr 客人扫结账单上的开票码自己申请（requested_by 记系统账号）';
