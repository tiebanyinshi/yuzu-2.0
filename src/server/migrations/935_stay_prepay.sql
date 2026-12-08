-- 收银台改版 ⑤a（店主 2026-12-07 CX10–CX14，docs/CASHIER_REVAMP.md 第 10 节）：买单不离场按手牌——离场的照常结账，
-- 留下的手牌在同一次结账里各记一笔「预付当前消费」。tag_deposits 加两列：
--   · pay_tx_id：这笔预付用的是哪笔扫码的钱（扫码的钱替留下的先付）；之后多出的、单独退的都原路退回付款人（CX13）；
--   · paid_in_checkout_id：在哪张结账单里和离场的一起收的（那张结账单的扫码钱还押着这笔预付时不能反结账）。
-- 两列都只在收的时候写，保护函数把它们加进不可改的那一组；新外键先 NOT VALID，936（不在事务里）再 VALIDATE 并建索引。
-- 风险已知：只加两列可空的列、两条外键、一条 CHECK、换保护函数、授权用途加三种；旧数据两列都空，满足新约束。
-- 回滚：先 docs/rollback/936_stay_prepay_validate.down.sql，再 docs/rollback/935_stay_prepay.down.sql。
ALTER TABLE tag_deposits ADD COLUMN pay_tx_id bigint, ADD COLUMN paid_in_checkout_id bigint;
ALTER TABLE tag_deposits ADD CONSTRAINT tag_deposits_pay_tx_id_fkey FOREIGN KEY (pay_tx_id) REFERENCES pay_transactions (id) NOT VALID;
ALTER TABLE tag_deposits ADD CONSTRAINT tag_deposits_paid_in_checkout_id_fkey FOREIGN KEY (paid_in_checkout_id) REFERENCES checkouts (id) NOT VALID;
ALTER TABLE tag_deposits ADD CONSTRAINT tag_deposits_pay_tx_chk CHECK (pay_tx_id IS NULL OR (method IN ('wechat', 'alipay') AND paid_in_checkout_id IS NOT NULL)) NOT VALID;
COMMENT ON COLUMN tag_deposits.pay_tx_id IS '收银台改版 CX12：这笔预付用的是哪笔扫码的钱（结账时替留下的手牌先付）；多出的、单独退的原路退回付款人（CX13）。空 = 不是扫码的钱';
COMMENT ON COLUMN tag_deposits.paid_in_checkout_id IS '收银台改版 CX12：在哪张结账单里和离场的手牌一起收的（买单不离场）；空 = 单独收的';

CREATE OR REPLACE FUNCTION yuzu_tag_deposit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '押金记录禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'held' AND NEW.status = 'refunded'
     AND (NEW.id, NEW.store_id, NEW.deposit_no, NEW.visit_id, NEW.method, NEW.amount, NEW.member_id, NEW.consumption_id, NEW.reason, NEW.ref,
          NEW.client_key, NEW.shift_id, NEW.business_date, NEW.staff_id, NEW.created_at, NEW.kind, NEW.payer_note, NEW.pay_tx_id, NEW.paid_in_checkout_id)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.store_id, OLD.deposit_no, OLD.visit_id, OLD.method, OLD.amount, OLD.member_id, OLD.consumption_id, OLD.reason, OLD.ref,
          OLD.client_key, OLD.shift_id, OLD.business_date, OLD.staff_id, OLD.created_at, OLD.kind, OLD.payer_note, OLD.pay_tx_id, OLD.paid_in_checkout_id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '押金只能从押着改成已退，不能修改' USING ERRCODE = 'P0001';
END $$;

-- 新的当场授权用途（照 162 的写法读出当时的约束再 OR 上）：prepay_refund 手牌还在店时退预付（CX09）、
-- member_attach 没带卡也没手机按手机号挂会员（CX62）、member_detach 撤下会员（CX66）
DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'auth_grants'::regclass AND conname = 'auth_grants_purpose_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原授权用途约束不存在'; END IF;
  ALTER TABLE auth_grants DROP CONSTRAINT auth_grants_purpose_check;
  EXECUTE format('ALTER TABLE auth_grants ADD CONSTRAINT auth_grants_purpose_check CHECK ((%s) OR purpose IN (''prepay_refund'', ''member_attach'', ''member_detach'')) NOT VALID', expression);
END $$;
