-- 收银台改版 CX54（店主 2026-12-07，docs/CASHIER_REVAMP.md 第 9 节）：没入账的扫码钱只能回到原来的手牌（桌台）；
-- 结账收的与充值收的不能互挪；挪到别的手牌要值班经理当场授权（新用途 pay_tx_reuse），进日报。
-- 扫码时记下这笔是为哪几张手牌（来访）或哪几桌（开台）收的；8.4.44 以前的、充值的两列都空（不限）。
-- 风险已知：只加两列可空的列、一条 CHECK（先 NOT VALID，934 再校验），守卫加上这两列不能改；授权用途约束照 162 的写法读出当时的再 OR 上。
-- 回滚：先 docs/rollback/934_pay_tx_scope_validate.down.sql，再 docs/rollback/933_pay_tx_scope.down.sql。
ALTER TABLE pay_transactions ADD COLUMN visit_ids bigint[], ADD COLUMN table_session_ids bigint[];

ALTER TABLE pay_transactions ADD CONSTRAINT pay_transactions_scope_check CHECK (
  (visit_ids IS NULL OR cardinality(visit_ids) BETWEEN 1 AND 30)
  AND (table_session_ids IS NULL OR cardinality(table_session_ids) BETWEEN 1 AND 10)
  AND (visit_ids IS NULL OR table_session_ids IS NULL)
  AND ((visit_ids IS NULL AND table_session_ids IS NULL) OR purpose = 'checkout')) NOT VALID;

COMMENT ON COLUMN pay_transactions.visit_ids IS '扫码时为哪几张手牌（来访 id）收的（CX54）：入账时结账要含其中一张，否则要值班经理授权；空 = 不限（8.4.44 以前的、充值的）';
COMMENT ON COLUMN pay_transactions.table_session_ids IS '扫码时为哪几桌（开台 id）收的（CX54）：入账时桌台结账要含其中一桌，否则要值班经理授权；空 = 不限';

CREATE OR REPLACE FUNCTION yuzu_pay_tx_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION '扫码收款记录不能删除' USING ERRCODE = 'P0001'; END IF;
  IF (NEW.out_trade_no, NEW.provider, NEW.adapter, NEW.purpose, NEW.amount_cents, NEW.client_key, NEW.request_hash, NEW.staff_id, NEW.shift_id, NEW.created_at, NEW.visit_ids, NEW.table_session_ids)
       IS DISTINCT FROM (OLD.out_trade_no, OLD.provider, OLD.adapter, OLD.purpose, OLD.amount_cents, OLD.client_key, OLD.request_hash, OLD.staff_id, OLD.shift_id, OLD.created_at, OLD.visit_ids, OLD.table_session_ids) THEN
    RAISE EXCEPTION '扫码收款的单号、方式、金额、经办人、为哪张手牌收的不能改' USING ERRCODE = 'P0001';
  END IF;
  -- 状态只往前走：paying → paid / failed / closed；之后不再变
  IF NEW.status IS DISTINCT FROM OLD.status AND OLD.status <> 'paying' THEN
    RAISE EXCEPTION '扫码收款的状态只能从「支付中」变成成功、失败或已撤单' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'paid' AND (NEW.provider_trade_no, NEW.paid_at) IS DISTINCT FROM (OLD.provider_trade_no, OLD.paid_at) THEN
    RAISE EXCEPTION '支付方单号、付款时间记下以后不能改' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.refund_cents < OLD.refund_cents THEN
    RAISE EXCEPTION '已申请的退款不能减少' USING ERRCODE = 'P0001';
  END IF;
  -- 退过款的交易不能再被用掉（解开可以）
  IF NEW.consumed_kind IS NOT NULL AND OLD.consumed_kind IS NULL AND NEW.refund_cents > 0 THEN
    RAISE EXCEPTION '这笔扫码收款已经申请过退款，不能再入账' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'auth_grants'::regclass AND conname = 'auth_grants_purpose_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原授权用途约束不存在'; END IF;
  ALTER TABLE auth_grants DROP CONSTRAINT auth_grants_purpose_check;
  EXECUTE format('ALTER TABLE auth_grants ADD CONSTRAINT auth_grants_purpose_check CHECK ((%s) OR purpose = ''pay_tx_reuse'') NOT VALID', expression);
END $$;
