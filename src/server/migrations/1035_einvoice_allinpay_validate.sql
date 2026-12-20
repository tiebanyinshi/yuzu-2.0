-- yuzu:no-transaction
-- 1034_einvoice_allinpay.sql 的约束校验（不开事务），再给开票申请的新列建索引（CONCURRENTLY，不挡写入）：
--   · 通联单号唯一（只含有单号的行）；冲红经办人的外键索引；每分钟任务按「下次去查的时刻」找要查的申请。
-- 风险已知：已有的开票申请新列都空、requested_via 只放宽，einvoice_qr_codes 是新表，VALIDATE 不会失败；三条索引都只含新列不空的行（升级时一行都没有）。
-- 回滚：docs/rollback/1035_einvoice_allinpay_validate.down.sql。

ALTER TABLE invoice_requests VALIDATE CONSTRAINT invoice_requests_reverse_requested_by_fkey;
ALTER TABLE invoice_requests VALIDATE CONSTRAINT invoice_requests_provider_chk;
ALTER TABLE invoice_requests VALIDATE CONSTRAINT invoice_requests_reverse_chk;
ALTER TABLE invoice_requests VALIDATE CONSTRAINT invoice_requests_requested_via_chk;

ALTER TABLE einvoice_qr_codes VALIDATE CONSTRAINT einvoice_qr_codes_store_id_fkey;
ALTER TABLE einvoice_qr_codes VALIDATE CONSTRAINT einvoice_qr_codes_checkout_id_fkey;
ALTER TABLE einvoice_qr_codes VALIDATE CONSTRAINT einvoice_qr_codes_invoice_request_id_fkey;
ALTER TABLE einvoice_qr_codes VALIDATE CONSTRAINT einvoice_qr_codes_values_chk;
ALTER TABLE einvoice_qr_codes VALIDATE CONSTRAINT einvoice_qr_codes_state_chk;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS invoice_requests_provider_order_no_uq ON invoice_requests (provider_order_no) WHERE provider_order_no IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS invoice_requests_reverse_requested_by_fk_idx ON invoice_requests (reverse_requested_by) WHERE reverse_requested_by IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS invoice_requests_provider_due_idx ON invoice_requests (provider_next_check_at) WHERE provider_next_check_at IS NOT NULL;
