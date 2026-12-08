-- 回滚 933_pay_tx_scope.sql（收银台改版 CX54）。先停服务、先备份；先执行 934 的回滚。
-- 挪到别的手牌的授权（pay_tx_reuse）回滚后旧版本不认：回滚前先确认没有还在有效期里的（5 分钟）：
--   SELECT id FROM auth_grants WHERE purpose = 'pay_tx_reuse' AND used_at IS NULL AND expires_at > now();
-- 守卫回到 148 的写法
CREATE OR REPLACE FUNCTION yuzu_pay_tx_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION '扫码收款记录不能删除' USING ERRCODE = 'P0001'; END IF;
  IF (NEW.out_trade_no, NEW.provider, NEW.adapter, NEW.purpose, NEW.amount_cents, NEW.client_key, NEW.request_hash, NEW.staff_id, NEW.shift_id, NEW.created_at)
       IS DISTINCT FROM (OLD.out_trade_no, OLD.provider, OLD.adapter, OLD.purpose, OLD.amount_cents, OLD.client_key, OLD.request_hash, OLD.staff_id, OLD.shift_id, OLD.created_at) THEN
    RAISE EXCEPTION '扫码收款的单号、方式、金额、经办人不能改' USING ERRCODE = 'P0001';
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
ALTER TABLE pay_transactions DROP CONSTRAINT IF EXISTS pay_transactions_scope_check, DROP COLUMN IF EXISTS table_session_ids, DROP COLUMN IF EXISTS visit_ids;
-- 授权用途约束：去掉 pay_tx_reuse（已用过的那几条授权记录先改成不再认的用途会违反约束，所以只在没有时才收紧）
DO $$
DECLARE expression text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth_grants WHERE purpose = 'pay_tx_reuse') THEN
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'auth_grants'::regclass AND conname = 'auth_grants_purpose_check';
    ALTER TABLE auth_grants DROP CONSTRAINT auth_grants_purpose_check;
    EXECUTE format('ALTER TABLE auth_grants ADD CONSTRAINT auth_grants_purpose_check CHECK (%s)', regexp_replace(expression, ' OR \(purpose = ''pay_tx_reuse''::text\)', '', 'g'));
  END IF;
END $$;
DELETE FROM schema_migrations WHERE version = '933_pay_tx_scope.sql';
