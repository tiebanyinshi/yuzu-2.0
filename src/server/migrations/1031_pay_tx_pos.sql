-- 通联 POS 刷卡（云MIS，店主 2026-12-19「刷卡用POS」TL2，docs/ALLINPAY.md 第 7 节）：收银台把金额推到通联 POS，客人刷卡，
-- 刷成了自动记银行卡收款，不用再手输参考号。交易沿用扫码收款的 pay_transactions（「收了钱没入账」、交班拦截、入账核对这些规矩都跟着有）：
--   provider 加 bank_card（POS 刷卡）；pos_desk_no 是推到哪台 POS（通联云MIS 的款台号），只有 bank_card 有、记下以后不能改；
--   pos_detail 是 POS 回来的凭证信息（卡号后四位、凭证号、批次号、终端号、云MIS 流水号、发卡行），不存完整卡号，只在到账那一下写。
--   provider_trade_no 记 POS 的系统参考号（和原来手输的「交易参考号」是同一个号）。
-- 在当时的约束上追加（读出原表达式再 OR 上新方式，不照旧名单重建，写法同 956）；新约束都先 NOT VALID，1032 再 VALIDATE。
-- 风险已知：只放宽方式的 CHECK、加两列可空的列与一条只管新列的 CHECK，不改数据、不重写表；已有的行方式都是 wechat / alipay、新列都空，满足新约束。
--   守卫照 933 的写法重写一遍，只多两条：款台号不能改；POS 凭证信息只在「支付中」那一下写。
-- 回滚：先 docs/rollback/1032_pay_tx_pos_validate.down.sql，再 docs/rollback/1031_pay_tx_pos.down.sql。

DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint
  WHERE conrelid = 'pay_transactions'::regclass AND conname = 'pay_transactions_provider_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原约束 pay_transactions_provider_check 不存在'; END IF;
  ALTER TABLE pay_transactions DROP CONSTRAINT pay_transactions_provider_check;
  EXECUTE format('ALTER TABLE pay_transactions ADD CONSTRAINT pay_transactions_provider_check CHECK ((%s) OR provider = ''bank_card'') NOT VALID', expression);
END $$;

ALTER TABLE pay_transactions ADD COLUMN pos_desk_no text, ADD COLUMN pos_detail jsonb;

ALTER TABLE pay_transactions ADD CONSTRAINT pay_transactions_pos_check CHECK (
  (provider = 'bank_card') = (pos_desk_no IS NOT NULL)
  AND (pos_desk_no IS NULL OR pos_desk_no ~ '^[0-9A-Za-z_-]{1,32}$')
  AND (pos_detail IS NULL OR (provider = 'bank_card' AND jsonb_typeof(pos_detail) = 'object'))) NOT VALID;

COMMENT ON COLUMN pay_transactions.provider IS '收款方式：wechat 微信、alipay 支付宝（扫付款码，TL1）；bank_card 银行卡（推到通联 POS 刷卡，TL2）';
COMMENT ON COLUMN pay_transactions.pos_desk_no IS 'POS 刷卡推到了哪台 POS（通联云MIS 的款台号，docs/ALLINPAY.md 第 7 节）；只有 bank_card 有，记下以后不能改';
COMMENT ON COLUMN pay_transactions.pos_detail IS 'POS 刷成以后回来的凭证信息：卡号后四位、凭证号、批次号、终端号、云MIS 流水号、发卡行（不存完整卡号）；只在到账那一下写';

CREATE OR REPLACE FUNCTION yuzu_pay_tx_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION '扫码收款记录不能删除' USING ERRCODE = 'P0001'; END IF;
  IF (NEW.out_trade_no, NEW.provider, NEW.adapter, NEW.purpose, NEW.amount_cents, NEW.client_key, NEW.request_hash, NEW.staff_id, NEW.shift_id, NEW.created_at, NEW.visit_ids, NEW.table_session_ids, NEW.pos_desk_no)
       IS DISTINCT FROM (OLD.out_trade_no, OLD.provider, OLD.adapter, OLD.purpose, OLD.amount_cents, OLD.client_key, OLD.request_hash, OLD.staff_id, OLD.shift_id, OLD.created_at, OLD.visit_ids, OLD.table_session_ids, OLD.pos_desk_no) THEN
    RAISE EXCEPTION '扫码收款的单号、方式、金额、经办人、推到哪台 POS、为哪张手牌收的不能改' USING ERRCODE = 'P0001';
  END IF;
  -- 状态只往前走：paying → paid / failed / closed；之后不再变
  IF NEW.status IS DISTINCT FROM OLD.status AND OLD.status <> 'paying' THEN
    RAISE EXCEPTION '扫码收款的状态只能从「支付中」变成成功、失败或已撤单' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'paid' AND (NEW.provider_trade_no, NEW.paid_at) IS DISTINCT FROM (OLD.provider_trade_no, OLD.paid_at) THEN
    RAISE EXCEPTION '支付方单号、付款时间记下以后不能改' USING ERRCODE = 'P0001';
  END IF;
  -- POS 的凭证信息只在「支付中」变成别的那一下写（到账时一起记下），之后不能改
  IF OLD.status <> 'paying' AND NEW.pos_detail IS DISTINCT FROM OLD.pos_detail THEN
    RAISE EXCEPTION 'POS 刷卡的凭证信息记下以后不能改' USING ERRCODE = 'P0001';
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
