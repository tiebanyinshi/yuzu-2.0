-- 通联全电发票（API 方式，店主 2026-12-19「我们也要求开通发票服务，我们采用使用api的方式」、选「印码自助＋前台代开」TL28；
-- docs/ALLINPAY.md 第 13 节，docs/FINANCE_V8021.md 第 3 节）：
--   · 开票申请 invoice_requests 加「交给通联开」那几列：通联那边的单号（cusorderid，全商户唯一，带随机尾巴）、交出去的开票内容（重交照这份原样交）、通联最近一次回的状态、
--     开失败 / 冲红失败的原因、下次去通联查的时刻、冲红（作废已开的）的原因与经办人——通联开票是异步的：交出去先回「已受理」，
--     开好、冲红好都要再去查，每分钟任务照「下次去查的时刻」查回；
--   · requested_via 在当时的约束上加 allinpay_qr：客人扫结账小票上的通联开票码自己开的（抬头是客人在通联页面填的，经办人记系统账号）；
--   · 新建 einvoice_qr_codes：打在结账小票上的通联开票码，一张结账单、一个金额一个码（退了款金额变了再打，换新码，旧码照样会被扫）；
--     客人扫码开好以后记进开票申请（同一笔已经有申请中 / 已开的，标「重复开票」等财务冲红其中一张，TL32）。
-- 守卫照 143 重写一遍，只是「处理」那几列多放上面新加的列（申请的内容照旧建了不改）。
-- 新约束、外键先 NOT VALID，1035 不开事务 VALIDATE、建索引。
-- 风险已知：invoice_requests 只加可空的列与只管新列的 CHECK，requested_via 只放宽，不改已有的行、不重写表；已有的行新列都空，满足新约束。
-- 回滚：先 docs/rollback/1035_einvoice_allinpay_validate.down.sql，再 docs/rollback/1034_einvoice_allinpay.down.sql（有通联开的发票或开票码时拒绝回滚）。

ALTER TABLE invoice_requests
  ADD COLUMN provider_order_no text,
  ADD COLUMN provider_request jsonb,
  ADD COLUMN provider_status text,
  ADD COLUMN provider_error text,
  ADD COLUMN provider_next_check_at timestamptz,
  ADD COLUMN reverse_reason text,
  ADD COLUMN reverse_requested_by bigint,
  ADD COLUMN reverse_requested_at timestamptz;

ALTER TABLE invoice_requests ADD CONSTRAINT invoice_requests_reverse_requested_by_fkey FOREIGN KEY (reverse_requested_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE invoice_requests ADD CONSTRAINT invoice_requests_provider_chk CHECK (
  (provider_order_no IS NULL OR provider_order_no ~ '^[0-9A-Z]{8,30}$')
  AND (provider_status IS NULL OR provider_status ~ '^[A-Za-z_]{1,40}$')
  AND (provider_error IS NULL OR char_length(provider_error) BETWEEN 1 AND 200)
  AND (provider_request IS NULL OR (jsonb_typeof(provider_request) = 'object' AND octet_length(provider_request::text) <= 8000))) NOT VALID;
-- 冲红只对已开的发票：申请了冲红，原因、经办人、时刻一起有；通联冲红好了记「已作废」时这三列留着（看得出是冲红的）
ALTER TABLE invoice_requests ADD CONSTRAINT invoice_requests_reverse_chk CHECK (
  (reverse_requested_at IS NULL) = (reverse_reason IS NULL)
  AND (reverse_requested_at IS NULL) = (reverse_requested_by IS NULL)
  AND (reverse_reason IS NULL OR char_length(btrim(reverse_reason)) BETWEEN 2 AND 200)
  AND (reverse_requested_at IS NULL OR status IN ('issued', 'voided'))) NOT VALID;

DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint
  WHERE conrelid = 'invoice_requests'::regclass AND conname = 'invoice_requests_requested_via_chk';
  IF expression IS NULL THEN RAISE EXCEPTION '原约束 invoice_requests_requested_via_chk 不存在'; END IF;
  ALTER TABLE invoice_requests DROP CONSTRAINT invoice_requests_requested_via_chk;
  EXECUTE format('ALTER TABLE invoice_requests ADD CONSTRAINT invoice_requests_requested_via_chk CHECK ((%s) OR requested_via = ''allinpay_qr'') NOT VALID', expression);
END $$;

COMMENT ON COLUMN invoice_requests.requested_via IS '谁申请的：staff 前台、财务在系统里申请 / qr 客人扫柚子自己的开票码申请（8.3.35 I20）/ allinpay_qr 客人扫结账小票上的通联开票码、在通联页面自己开的（TL28，requested_by 记系统账号）';
COMMENT ON COLUMN invoice_requests.provider_order_no IS '交给通联开时的单号（cusorderid，YZI + 日期 + 序号 + 随机尾巴，全商户唯一）；开失败重交换一个新号。客人扫通联码开的是那个码的单号（YZQ 开头）';
COMMENT ON COLUMN invoice_requests.provider_request IS '交给通联开的那一次的开票内容（金额（分）、商品行、抬头、票种、备注；不含单号），真交出去时记下；查不到原样重交时照这份交，不按后来改过的设置重算。等交的是空';
COMMENT ON COLUMN invoice_requests.provider_status IS '通联最近一次回的状态：ISSUE_ACCEPTED 已受理、ISSUED 已开、REVERSE_ACCEPTED 冲红已受理、REVERSED 已冲红、ISSUE_FAILED / REVERSE_FAILED 失败、none 通联没有这张；queued 等交（结账不满 15 秒）、submitted 交了还不知道通联收没收到';
COMMENT ON COLUMN invoice_requests.provider_error IS '通联开票失败、冲红失败的原因（通联回的，最多 200 字），财务据此改了重交、驳回或手工开';
COMMENT ON COLUMN invoice_requests.provider_next_check_at IS '每分钟任务下次去通联查这张的时刻（交了没结果、等开好、等冲红好）；不用再查的是空';
COMMENT ON COLUMN invoice_requests.reverse_reason IS '冲红原因：财务作废通联开的发票时写，交通联冲红；通联回已冲红才记「已作废」（void_reason 抄这一句）';
COMMENT ON COLUMN invoice_requests.reverse_requested_by IS '谁申请的冲红';
COMMENT ON COLUMN invoice_requests.reverse_requested_at IS '什么时候申请的冲红；有值、状态还是已开的就是「冲红中」';

-- 守卫：照 143 的规矩（申请的内容建了不改，驳回、作废以后不能再改），「处理」那几列多放通联开票的
CREATE OR REPLACE FUNCTION yuzu_invoice_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  handling constant text[] := ARRAY['status', 'invoice_no', 'invoice_date', 'file_id', 'issued_via', 'provider_ref', 'reject_reason',
                                    'void_reason', 'version', 'handled_by', 'handled_at', 'voided_by', 'voided_at',
                                    'provider_order_no', 'provider_request', 'provider_status', 'provider_error', 'provider_next_check_at',
                                    'reverse_reason', 'reverse_requested_by', 'reverse_requested_at'];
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

CREATE TABLE einvoice_qr_codes (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id            bigint NOT NULL DEFAULT yuzu_store(),
  checkout_id         bigint NOT NULL,
  amount_cents        bigint NOT NULL,
  order_no            text NOT NULL,
  provider_ref        text,
  qr_url              text,
  state               text NOT NULL DEFAULT 'creating',
  provider_status     text,
  invoice_request_id  bigint,
  invoice_no          text,
  issued_cents        bigint,
  duplicate           boolean NOT NULL DEFAULT false,
  next_check_at       timestamptz,
  checked_at          timestamptz,
  last_error          text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE einvoice_qr_codes ADD CONSTRAINT einvoice_qr_codes_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE einvoice_qr_codes ADD CONSTRAINT einvoice_qr_codes_checkout_id_fkey FOREIGN KEY (checkout_id) REFERENCES checkouts (id) NOT VALID;
ALTER TABLE einvoice_qr_codes ADD CONSTRAINT einvoice_qr_codes_invoice_request_id_fkey FOREIGN KEY (invoice_request_id) REFERENCES invoice_requests (id) NOT VALID;
ALTER TABLE einvoice_qr_codes ADD CONSTRAINT einvoice_qr_codes_values_chk CHECK (
  amount_cents > 0
  AND order_no ~ '^YZQ[0-9A-Z]{17}$'
  AND state IN ('creating', 'open', 'issued', 'reversed', 'failed', 'expired')
  AND (provider_ref IS NULL OR char_length(provider_ref) BETWEEN 1 AND 50)
  AND (qr_url IS NULL OR (qr_url ~ '^https://[^\s]+$' AND length(qr_url) <= 508))
  AND (provider_status IS NULL OR provider_status ~ '^[A-Za-z_]{1,40}$')
  AND (invoice_no IS NULL OR char_length(btrim(invoice_no)) BETWEEN 1 AND 50)
  AND (issued_cents IS NULL OR issued_cents > 0)
  AND (last_error IS NULL OR char_length(last_error) BETWEEN 1 AND 200)) NOT VALID;
-- 打得出去的码一定有申请单号与二维码；开出来的一定有发票号码与金额
ALTER TABLE einvoice_qr_codes ADD CONSTRAINT einvoice_qr_codes_state_chk CHECK (
  (state IN ('creating', 'failed') OR (provider_ref IS NOT NULL AND qr_url IS NOT NULL))
  AND (state NOT IN ('issued', 'reversed') OR (invoice_no IS NOT NULL AND issued_cents IS NOT NULL))
  AND (NOT duplicate OR state = 'issued')) NOT VALID;

CREATE UNIQUE INDEX einvoice_qr_codes_order_no_uq ON einvoice_qr_codes (order_no);
-- 一张结账单、一个金额同时只有一个能打的码（两台同时打印只向通联要一次）
CREATE UNIQUE INDEX einvoice_qr_codes_open_uq ON einvoice_qr_codes (checkout_id, amount_cents) WHERE state IN ('creating', 'open');
CREATE INDEX einvoice_qr_codes_store_id_fk_idx ON einvoice_qr_codes (store_id);
CREATE INDEX einvoice_qr_codes_checkout_id_fk_idx ON einvoice_qr_codes (checkout_id);
CREATE INDEX einvoice_qr_codes_invoice_request_id_fk_idx ON einvoice_qr_codes (invoice_request_id) WHERE invoice_request_id IS NOT NULL;
CREATE INDEX einvoice_qr_codes_due_idx ON einvoice_qr_codes (next_check_at) WHERE next_check_at IS NOT NULL;

COMMENT ON TABLE einvoice_qr_codes IS '打在结账小票上的通联开票码（TL28）：一张结账单、一个金额一个码；客人微信扫码、在通联页面填抬头开票，发票进微信卡包。每分钟任务按 next_check_at 去通联查，开好的记进开票申请（requested_via = allinpay_qr）';
COMMENT ON COLUMN einvoice_qr_codes.amount_cents IS '码上的开票金额（分）：打印那一刻这张结账单能开的（现金类实收减退款，CW13）';
COMMENT ON COLUMN einvoice_qr_codes.order_no IS '向通联要码时的单号（cusorderid，YZQ + 17 位，全商户唯一）';
COMMENT ON COLUMN einvoice_qr_codes.provider_ref IS '通联回的发票申请单号（applyid），查状态、冲红用';
COMMENT ON COLUMN einvoice_qr_codes.qr_url IS '通联回的开票链接（打成二维码）';
COMMENT ON COLUMN einvoice_qr_codes.state IS 'creating 正在向通联要 / open 打得出去、客人还没开 / issued 客人开好了 / reversed 已冲红 / failed 没要到（不打码）/ expired 满 31 天不再查';
COMMENT ON COLUMN einvoice_qr_codes.provider_status IS '通联最近一次回的状态（scan 客人还没扫、ISSUE_ACCEPTED、ISSUED、ISSUE_FAILED、REVERSED……）';
COMMENT ON COLUMN einvoice_qr_codes.invoice_request_id IS '开好以后记进的开票申请（重复开票、还没记进去的是空）';
COMMENT ON COLUMN einvoice_qr_codes.invoice_no IS '客人开出来的发票号码';
COMMENT ON COLUMN einvoice_qr_codes.issued_cents IS '客人开出来的发票金额（分，通联详情里的价税合计）';
COMMENT ON COLUMN einvoice_qr_codes.duplicate IS '重复开票：客人开好时这张结账单已经有申请中 / 已开的发票，没记进开票申请，等财务冲红其中一张（TL32）';
COMMENT ON COLUMN einvoice_qr_codes.next_check_at IS '每分钟任务下次去通联查这个码的时刻；不用再查的是空';
COMMENT ON COLUMN einvoice_qr_codes.last_error IS '最近一次没要到码、没查成的原因';
