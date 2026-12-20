-- 回滚 1034_einvoice_allinpay.sql（通联全电发票，TL28）。先停服务、先备份；先执行 1035 的回滚。
-- 已经交给通联开过票（有通联单号的申请）或打出过通联开票码时中止：那些是税务上真开出去的发票，回滚前请先导出留底
-- （申请号、通联单号、申请单号、发票号码、金额），再手动处理；客人扫码开的那几张申请（requested_via = allinpay_qr）也在其中。
DO $$
DECLARE expression text;
BEGIN
  IF EXISTS (SELECT 1 FROM invoice_requests WHERE provider_order_no IS NOT NULL OR requested_via = 'allinpay_qr')
     OR EXISTS (SELECT 1 FROM einvoice_qr_codes) THEN
    RAISE EXCEPTION '已经有交给通联开的发票或打出去的通联开票码，回滚前请先导出留底并手动处理';
  END IF;
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint
  WHERE conrelid = 'invoice_requests'::regclass AND conname = 'invoice_requests_requested_via_chk';
  IF expression IS NULL OR position(' OR (requested_via = ''allinpay_qr''::text)' IN expression) = 0 THEN
    RAISE EXCEPTION '约束里找不到 1034 追加的 allinpay_qr，请手动核对 invoice_requests_requested_via_chk';
  END IF;
  ALTER TABLE invoice_requests DROP CONSTRAINT invoice_requests_requested_via_chk;
  EXECUTE format('ALTER TABLE invoice_requests ADD CONSTRAINT invoice_requests_requested_via_chk CHECK (%s)', replace(expression, ' OR (requested_via = ''allinpay_qr''::text)', ''));
END $$;
DROP TABLE IF EXISTS einvoice_qr_codes;
-- 守卫回到 143 的写法
CREATE OR REPLACE FUNCTION yuzu_invoice_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  handling constant text[] := ARRAY['status', 'invoice_no', 'invoice_date', 'file_id', 'issued_via', 'provider_ref', 'reject_reason',
                                    'void_reason', 'version', 'handled_by', 'handled_at', 'voided_by', 'voided_at'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '开票申请不能删除，不要了请作废' USING ERRCODE = 'P0001';
  END IF;
  IF (to_jsonb(NEW) - handling) IS DISTINCT FROM (to_jsonb(OLD) - handling) THEN
    RAISE EXCEPTION '开票申请的内容建了就不能改，错了请作废后重新申请' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status IN ('rejected', 'voided') THEN
    RAISE EXCEPTION '已驳回、已作废的开票申请不能再改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE invoice_requests DROP CONSTRAINT IF EXISTS invoice_requests_reverse_chk;
ALTER TABLE invoice_requests DROP CONSTRAINT IF EXISTS invoice_requests_provider_chk;
ALTER TABLE invoice_requests DROP CONSTRAINT IF EXISTS invoice_requests_reverse_requested_by_fkey;
ALTER TABLE invoice_requests
  DROP COLUMN IF EXISTS provider_order_no,
  DROP COLUMN IF EXISTS provider_request,
  DROP COLUMN IF EXISTS provider_status,
  DROP COLUMN IF EXISTS provider_error,
  DROP COLUMN IF EXISTS provider_next_check_at,
  DROP COLUMN IF EXISTS reverse_reason,
  DROP COLUMN IF EXISTS reverse_requested_by,
  DROP COLUMN IF EXISTS reverse_requested_at;
COMMENT ON COLUMN invoice_requests.requested_via IS '谁申请的（8.3.35 I20）：staff 前台、财务在系统里申请 / qr 客人扫结账单上的开票码自己申请（requested_by 记系统账号）';
DELETE FROM schema_migrations WHERE version = '1034_einvoice_allinpay.sql';
