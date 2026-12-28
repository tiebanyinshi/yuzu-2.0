-- 通联旧开票单号补查（#1013，docs/ALLINPAY.md）。仅保留单号和核对结果，不复制抬头、税号或开票内容。
-- 回滚见 docs/rollback/1183_einvoice_followups.down.sql。只增加独立表，不改原发票申请。
CREATE TABLE einvoice_followups (
  order_no text PRIMARY KEY,
  -- 销售方主体随原申请，不能从执行定时任务的门店推断。
  request_id bigint NOT NULL,
  abandoned_at timestamptz NOT NULL,
  next_check_at timestamptz,
  checked_at timestamptz,
  detected_at timestamptz,
  reversed_at timestamptz
);
COMMENT ON TABLE einvoice_followups IS '通联开票超时单号补查。原申请换号后仍按旧号核对，迟到开票提醒财务，确认冲红后撤下提醒。';
COMMENT ON COLUMN einvoice_followups.order_no IS '交给通联时的商户订单号（cusorderid），旧单只查不交';
COMMENT ON COLUMN einvoice_followups.next_check_at IS '下次补查时间，也用于领取后暂缓再次领取；空为已结束';
COMMENT ON COLUMN einvoice_followups.detected_at IS '第一次查到已开票的时刻';
COMMENT ON COLUMN einvoice_followups.reversed_at IS '查到旧单已冲红的时刻';
ALTER TABLE einvoice_followups ADD CONSTRAINT einvoice_followups_request_fk FOREIGN KEY (request_id) REFERENCES invoice_requests (id) NOT VALID;
CREATE INDEX einvoice_followups_request_idx ON einvoice_followups (request_id);
CREATE INDEX einvoice_followups_due_idx ON einvoice_followups (next_check_at, order_no) WHERE next_check_at IS NOT NULL;
CREATE INDEX einvoice_followups_notice_idx ON einvoice_followups (detected_at DESC) WHERE detected_at IS NOT NULL AND reversed_at IS NULL;
