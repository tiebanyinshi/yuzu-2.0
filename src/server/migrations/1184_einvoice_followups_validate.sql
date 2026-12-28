-- yuzu:no-transaction
-- 通联旧单补查（docs/ALLINPAY.md），回滚见 docs/rollback/1184_einvoice_followups_validate.down.sql。
ALTER TABLE einvoice_followups VALIDATE CONSTRAINT einvoice_followups_request_fk;
