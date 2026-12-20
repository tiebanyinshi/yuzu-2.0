-- 回滚 1031_pay_tx_pos.sql（通联 POS 刷卡）。先停服务、先备份；先执行 1032 的回滚。
-- 已经有 POS 刷卡的交易（provider = bank_card）时中止：那几笔是真收过的钱，回滚前请先导出留底（单号、参考号、金额、用在哪张单），再手动处理。
DO $$
DECLARE expression text;
BEGIN
  IF EXISTS (SELECT 1 FROM pay_transactions WHERE provider = 'bank_card') THEN
    RAISE EXCEPTION '已经有 POS 刷卡的交易，回滚前请先导出留底并手动处理';
  END IF;
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint
  WHERE conrelid = 'pay_transactions'::regclass AND conname = 'pay_transactions_provider_check';
  IF expression IS NULL OR position(' OR (provider = ''bank_card''::text)' IN expression) = 0 THEN
    RAISE EXCEPTION '约束里找不到 1031 追加的 bank_card，请手动核对 pay_transactions_provider_check';
  END IF;
  ALTER TABLE pay_transactions DROP CONSTRAINT pay_transactions_provider_check;
  EXECUTE format('ALTER TABLE pay_transactions ADD CONSTRAINT pay_transactions_provider_check CHECK (%s)', replace(expression, ' OR (provider = ''bank_card''::text)', ''));
END $$;
-- 守卫回到 933 的写法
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
ALTER TABLE pay_transactions DROP CONSTRAINT IF EXISTS pay_transactions_pos_check, DROP COLUMN IF EXISTS pos_detail, DROP COLUMN IF EXISTS pos_desk_no;
COMMENT ON COLUMN pay_transactions.provider IS NULL;
DELETE FROM schema_migrations WHERE version = '1031_pay_tx_pos.sql';
