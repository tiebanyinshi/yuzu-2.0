-- 退储值审批（店主 2026-12-24、12-25 放行，设计见 docs/WALLET_LOTS.md 第 6 节；CZT7、CZT8、CZT17）：
--   ① wallet_refund_requests：退储值申请单。提交 → 财务核对 → 店主批准 → 办理（原路退）或待打款（公司转账）→ 退完；中间可以驳回、撤回。
--      提交、核对、批准不能是同一个人：服务端核对，这里的约束再兜一层。同一位会员同时只有一张没办完的（部分唯一索引）；
--   ② wallet_refund_request_events：每一步一条（谁、什么时候、意见），只追加；
--   ③ wallet_refund_checks：当场授权的退储值，财务第二天逐张核对的记录，只追加；
--   ④ 操作编号与「确认作废」加 refund_request（申请单的每一步）、refund_check（每日核对）；
--   ⑤ 新权限「核对退储值」（memberRefund.review）给财务部负责人与员工；「批准退储值」（memberRefund.approve）只有店主，不另加岗位。
-- 只在后台填的启用日期（walletLotsFrom）到了以后才会有申请单；没启用时这几张表是空的。
-- 外键、CHECK 先 NOT VALID，1132 再 VALIDATE；外键各建索引。
-- 风险已知：只加表、加岗位的建议权限、放宽两条取值约束，不改已有数据。
-- 回滚：先 docs/rollback/1132_wallet_refund_requests_validate.down.sql，再 docs/rollback/1131_wallet_refund_requests.down.sql。

-- ───────────── ① 申请单 ─────────────
CREATE TABLE wallet_refund_requests (
  id             bigserial PRIMARY KEY,
  request_no     text NOT NULL UNIQUE,
  store_id       bigint NOT NULL DEFAULT yuzu_store(),
  member_id      bigint NOT NULL,
  mode           text NOT NULL,
  reason_name    text NOT NULL,
  note           text NOT NULL DEFAULT '',
  amount         bigint NOT NULL,
  plan           jsonb NOT NULL,
  policy         jsonb NOT NULL,
  needs          jsonb NOT NULL,
  route          text NOT NULL,
  payer_name     text NOT NULL DEFAULT '',
  payee_name     text NOT NULL DEFAULT '',
  payee_bank     text NOT NULL DEFAULT '',
  payee_account  text NOT NULL DEFAULT '',
  payee_reason   text NOT NULL DEFAULT '',
  status         text NOT NULL DEFAULT 'submitted',
  requested_by   bigint NOT NULL,
  requested_at   timestamptz NOT NULL,
  business_date  date NOT NULL,
  reviewed_by    bigint,
  approved_by    bigint,
  bank_ref       text NOT NULL DEFAULT '',
  refund_id      bigint,
  closed_at      timestamptz
);
ALTER TABLE wallet_refund_requests ADD CONSTRAINT wallet_refund_requests_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE wallet_refund_requests ADD CONSTRAINT wallet_refund_requests_member_id_fkey FOREIGN KEY (member_id) REFERENCES members (id) NOT VALID;
ALTER TABLE wallet_refund_requests ADD CONSTRAINT wallet_refund_requests_requested_by_fkey FOREIGN KEY (requested_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE wallet_refund_requests ADD CONSTRAINT wallet_refund_requests_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE wallet_refund_requests ADD CONSTRAINT wallet_refund_requests_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE wallet_refund_requests ADD CONSTRAINT wallet_refund_requests_refund_id_fkey FOREIGN KEY (refund_id) REFERENCES member_refunds (id) NOT VALID;
ALTER TABLE wallet_refund_requests ADD CONSTRAINT wallet_refund_requests_values_check
  CHECK (mode IN ('latest', 'all') AND route IN ('original', 'transfer') AND amount > 0
         AND status IN ('submitted', 'reviewed', 'approved', 'awaiting_payment', 'done', 'rejected', 'withdrawn')) NOT VALID;
-- 三步三个人：服务端漏了这里也写不进去
ALTER TABLE wallet_refund_requests ADD CONSTRAINT wallet_refund_requests_people_check
  CHECK (reviewed_by IS DISTINCT FROM requested_by AND approved_by IS DISTINCT FROM requested_by
         AND (approved_by IS NULL OR (reviewed_by IS NOT NULL AND approved_by <> reviewed_by))) NOT VALID;
ALTER TABLE wallet_refund_requests ADD CONSTRAINT wallet_refund_requests_status_check
  CHECK ((status = 'submitted') <= (reviewed_by IS NULL) AND (status = 'reviewed') <= (reviewed_by IS NOT NULL AND approved_by IS NULL)
         AND (status IN ('approved', 'awaiting_payment', 'done')) <= (approved_by IS NOT NULL)
         AND (status = 'approved') <= (route = 'original') AND (status = 'awaiting_payment') <= (route = 'transfer')
         AND (status = 'done') = (refund_id IS NOT NULL)
         AND (status IN ('done', 'rejected', 'withdrawn')) = (closed_at IS NOT NULL)) NOT VALID;
-- 转账的：收款人、开户行、账号都要有；和付款人不是同一个人要写原因；退完的要有银行流水号
ALTER TABLE wallet_refund_requests ADD CONSTRAINT wallet_refund_requests_transfer_check
  CHECK (route = 'original' OR (char_length(payer_name) >= 2 AND char_length(payee_name) >= 2 AND char_length(payee_bank) >= 2 AND char_length(payee_account) >= 6
         AND (payee_name = payer_name OR char_length(payee_reason) >= 2) AND (status <> 'done' OR char_length(bank_ref) >= 4))) NOT VALID;
ALTER TABLE wallet_refund_requests ADD CONSTRAINT wallet_refund_requests_text_check
  CHECK (char_length(reason_name) BETWEEN 1 AND 40 AND char_length(note) <= 200 AND char_length(payer_name) <= 40 AND char_length(payee_name) <= 40
         AND char_length(payee_bank) <= 60 AND char_length(payee_account) <= 40 AND char_length(payee_reason) <= 200 AND char_length(bank_ref) <= 64) NOT VALID;
CREATE UNIQUE INDEX wallet_refund_requests_open_uq ON wallet_refund_requests (member_id) WHERE status IN ('submitted', 'reviewed', 'approved', 'awaiting_payment');
CREATE UNIQUE INDEX wallet_refund_requests_refund_uq ON wallet_refund_requests (refund_id) WHERE refund_id IS NOT NULL;
CREATE UNIQUE INDEX wallet_refund_requests_bank_ref_uq ON wallet_refund_requests (bank_ref) WHERE bank_ref <> '';
CREATE INDEX wallet_refund_requests_member_idx ON wallet_refund_requests (member_id, id);
CREATE INDEX wallet_refund_requests_store_idx ON wallet_refund_requests (store_id, status, id);
CREATE INDEX wallet_refund_requests_requested_by_idx ON wallet_refund_requests (requested_by);
CREATE INDEX wallet_refund_requests_reviewed_by_idx ON wallet_refund_requests (reviewed_by) WHERE reviewed_by IS NOT NULL;
CREATE INDEX wallet_refund_requests_approved_by_idx ON wallet_refund_requests (approved_by) WHERE approved_by IS NOT NULL;
COMMENT ON TABLE wallet_refund_requests IS '退储值申请单（docs/WALLET_LOTS.md 第 6 节）：超过界限、不能原路退、开过发票要放行的走这里；办完才出退储值单（member_refunds）';
COMMENT ON COLUMN wallet_refund_requests.mode IS '退法：latest 退最近一笔；all 全部结清';
COMMENT ON COLUMN wallet_refund_requests.amount IS '退给客人的钱（分），服务端算的，批准以后不变';
COMMENT ON COLUMN wallet_refund_requests.plan IS '提交时算好的退款明细（每一笔充了多少、花了多少、退多少），核对和批准看的就是它';
COMMENT ON COLUMN wallet_refund_requests.policy IS '提交时的退款设置：办理时照它算，中间改设置不影响已提交的';
COMMENT ON COLUMN wallet_refund_requests.needs IS '为什么要审批：amount 累计超过界限；route 不能原路退；invoice 开过发票没红冲';
COMMENT ON COLUMN wallet_refund_requests.route IS 'original 照原收款方式退；transfer 财务从公司账户转账，填流水号、传凭证才算退完';
COMMENT ON COLUMN wallet_refund_requests.status IS 'submitted 待财务核对；reviewed 待店主批准；approved 待办理；awaiting_payment 待打款；done 已退完；rejected 已驳回；withdrawn 已撤回';
COMMENT ON COLUMN wallet_refund_requests.payer_name IS '当时付款的人（转账退的才填）';
COMMENT ON COLUMN wallet_refund_requests.payee_reason IS '收款人和付款人不是同一个人时写的原因';
COMMENT ON COLUMN wallet_refund_requests.bank_ref IS '公司账户转账的银行流水号，一个流水号只能用在一张申请单上';

-- ───────────── ② 每一步 ─────────────
CREATE TABLE wallet_refund_request_events (
  id          bigserial PRIMARY KEY,
  request_id  bigint NOT NULL,
  kind        text NOT NULL,
  actor_id    bigint NOT NULL,
  note        text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL
);
ALTER TABLE wallet_refund_request_events ADD CONSTRAINT wallet_refund_request_events_request_id_fkey FOREIGN KEY (request_id) REFERENCES wallet_refund_requests (id) NOT VALID;
ALTER TABLE wallet_refund_request_events ADD CONSTRAINT wallet_refund_request_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES staff (id) NOT VALID;
ALTER TABLE wallet_refund_request_events ADD CONSTRAINT wallet_refund_request_events_kind_check
  CHECK (kind IN ('submit', 'review', 'approve', 'reject', 'withdraw', 'complete', 'pay') AND char_length(note) <= 200) NOT VALID;
CREATE INDEX wallet_refund_request_events_request_idx ON wallet_refund_request_events (request_id, id);
CREATE INDEX wallet_refund_request_events_actor_idx ON wallet_refund_request_events (actor_id);
CREATE TRIGGER wallet_refund_request_events_append_only BEFORE UPDATE OR DELETE ON wallet_refund_request_events
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE wallet_refund_request_events IS '退储值申请单的每一步：谁、什么时候、意见，只追加';
COMMENT ON COLUMN wallet_refund_request_events.kind IS 'submit 提交；review 财务核对；approve 店主批准；reject 驳回；withdraw 撤回；complete 办理完；pay 打款完';

-- ───────────── ③ 每日核对 ─────────────
CREATE TABLE wallet_refund_checks (
  id          bigserial PRIMARY KEY,
  refund_id   bigint NOT NULL,
  result      text NOT NULL,
  note        text NOT NULL DEFAULT '',
  checked_by  bigint NOT NULL,
  created_at  timestamptz NOT NULL
);
ALTER TABLE wallet_refund_checks ADD CONSTRAINT wallet_refund_checks_refund_id_fkey FOREIGN KEY (refund_id) REFERENCES member_refunds (id) NOT VALID;
ALTER TABLE wallet_refund_checks ADD CONSTRAINT wallet_refund_checks_checked_by_fkey FOREIGN KEY (checked_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE wallet_refund_checks ADD CONSTRAINT wallet_refund_checks_result_check
  CHECK (result IN ('ok', 'issue') AND char_length(note) <= 200 AND (result = 'ok' OR char_length(note) >= 2)) NOT VALID;
CREATE INDEX wallet_refund_checks_refund_idx ON wallet_refund_checks (refund_id, id);
CREATE UNIQUE INDEX wallet_refund_checks_ok_uq ON wallet_refund_checks (refund_id) WHERE result = 'ok';
CREATE INDEX wallet_refund_checks_checked_by_idx ON wallet_refund_checks (checked_by);
CREATE TRIGGER wallet_refund_checks_append_only BEFORE UPDATE OR DELETE ON wallet_refund_checks
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE wallet_refund_checks IS '当场授权的退储值，财务第二天的核对记录，只追加：ok 对得上（一张只能有一条）；issue 有出入（写备注），查清以后再记一条 ok';

-- ───────────── ④ 操作编号（在当时的约束上追加） ─────────────
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression
      FROM pg_constraint
     WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NULL THEN
      RAISE EXCEPTION '找不到 %.%_op_type_check 约束', t, t;
    END IF;
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''refund_request'', ''refund_check'')) NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;

-- ───────────── ⑤ 岗位的建议权限 ─────────────
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', c.key,
  jsonb_build_object('added', '["memberRefund.review"]'::jsonb, 'removed', '[]'::jsonb, 'note', '财务核对退储值（店主 2026-12-25，迁移 1131）')
FROM position_catalog c
WHERE c.key IN ('finance.lead', 'finance.staff')
  AND NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key AND s.permission = 'memberRefund.review')
ORDER BY c.key COLLATE "C";
INSERT INTO position_suggestions (position_key, permission)
SELECT l.position_key, 'memberRefund.review'
FROM position_config_log l
WHERE l.action = 'suggestions' AND l.detail->>'note' = '财务核对退储值（店主 2026-12-25，迁移 1131）'
ON CONFLICT DO NOTHING;
