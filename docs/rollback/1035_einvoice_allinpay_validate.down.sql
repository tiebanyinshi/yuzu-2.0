-- 回滚 1035_einvoice_allinpay_validate.sql：VALIDATE 不用撤（1034 的回滚会删掉这些约束）；删掉开票申请新列上的三条索引，再删登记。先回滚它，再回滚 1034。
DROP INDEX IF EXISTS invoice_requests_provider_order_no_uq;
DROP INDEX IF EXISTS invoice_requests_reverse_requested_by_fk_idx;
DROP INDEX IF EXISTS invoice_requests_provider_due_idx;
DELETE FROM schema_migrations WHERE version = '1035_einvoice_allinpay_validate.sql';
