-- 团员结账收会员卡、团购券、挂账、港元（店主 2026-12-18 CX100「四种都照普通结账开，只收这位团员自己付的部分」，docs/PENDING_DECISIONS.md CX100、CX102，
-- docs/CASHIER_REVAMP.md 第 15.8 节）：团员离场时收的钱照旧记成这张牌的「预付当前消费」（tag_deposits），团队最后一起结账时抵扣。这一对迁移把四种要的列
-- 与约束一次建全，后面几段不再加：
--   ① tag_deposits：carried（照原方式转记：会员卡、挂账付的，最后结账时照原来的方式转到结账单，不退回、不改收现金）、ar_account_id（挂到哪个
--      协议单位）、fx_*（收的是港元时客人实给多少、汇率、折合、找零，写法同 checkout_payments 的五列，迁移 760）；收款方式约束加 on_account；
--   ② ar_charges.note：团员挂的账写团员手牌号与团队主手牌；
--   ③ visit_group_buys.leave_cents：团员离场时这张团购券抵了多少，最后一起结账照这个数抵，不多占主手牌的。
-- 哪一段代码写哪几列（分几张 PR 接上）：港元写 fx_*，挂账写 carried、ar_account_id、note，团购券写 leave_cents；会员卡也标 carried，等储值分批（1127–1128）合并以后再接。
-- 收款方式的约束在当时的表达式上追加（读出原表达式再 OR，不照旧名单重建，写法见 943）；新约束都先 NOT VALID，1138 再 VALIDATE、建外键索引。
-- 三个保护函数照当前版本（935、101、814）重写，只把新列（tag_deposits 连同 682 的 round_off）加进不可改的那一组；leave_cents 只许在登记着时由空写成有值一次。
-- 重复执行不报错、不多改。
-- 风险已知：只加可空或带常量默认值的列（不重写表）、放宽一条 CHECK、换三个保护函数；已有的行都满足新约束，不改已有数据。
-- 回滚：先 docs/rollback/1138_team_leave_tenders_validate.down.sql，再 docs/rollback/1137_team_leave_tenders.down.sql。

ALTER TABLE tag_deposits
  ADD COLUMN IF NOT EXISTS carried boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS ar_account_id bigint,
  ADD COLUMN IF NOT EXISTS fx_currency text,
  ADD COLUMN IF NOT EXISTS fx_tendered integer,
  ADD COLUMN IF NOT EXISTS fx_rate_ppm integer,
  ADD COLUMN IF NOT EXISTS fx_worth integer,
  ADD COLUMN IF NOT EXISTS fx_change integer;

DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint
  WHERE conrelid = 'tag_deposits'::regclass AND conname = 'tag_deposits_method_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原约束 tag_deposits_method_check 不存在'; END IF;
  IF position('on_account' IN expression) = 0 THEN
    ALTER TABLE tag_deposits DROP CONSTRAINT tag_deposits_method_check;
    EXECUTE format('ALTER TABLE tag_deposits ADD CONSTRAINT tag_deposits_method_check CHECK ((%s) OR method = ''on_account'') NOT VALID', expression);
  END IF;
END $$;

ALTER TABLE tag_deposits DROP CONSTRAINT IF EXISTS tag_deposits_ar_account_id_fkey;
ALTER TABLE tag_deposits ADD CONSTRAINT tag_deposits_ar_account_id_fkey FOREIGN KEY (ar_account_id) REFERENCES ar_accounts (id) NOT VALID;
-- 照原方式转记的只有团员离场自付的会员卡、挂账（现金类本来就照押金抵扣，不用标）
ALTER TABLE tag_deposits DROP CONSTRAINT IF EXISTS tag_deposits_carried_chk;
ALTER TABLE tag_deposits ADD CONSTRAINT tag_deposits_carried_chk CHECK (NOT carried OR (kind = 'current_bill_prepay' AND method IN ('wallet', 'on_account'))) NOT VALID;
-- 挂账一定写协议单位、一定转记；别的方式不写协议单位
ALTER TABLE tag_deposits DROP CONSTRAINT IF EXISTS tag_deposits_account_chk;
ALTER TABLE tag_deposits ADD CONSTRAINT tag_deposits_account_chk CHECK ((method = 'on_account') = (ar_account_id IS NOT NULL) AND (method <> 'on_account' OR carried)) NOT VALID;
-- 港元五列一起有或一起没有，只有现金能有；一笔港元付几张牌时只记在第一段上，所以折合可以比这一段的金额加找零还多
ALTER TABLE tag_deposits DROP CONSTRAINT IF EXISTS tag_deposits_fx_chk;
ALTER TABLE tag_deposits ADD CONSTRAINT tag_deposits_fx_chk CHECK (
  (fx_currency IS NULL AND fx_tendered IS NULL AND fx_rate_ppm IS NULL AND fx_worth IS NULL AND fx_change IS NULL) OR
  (method = 'cash' AND fx_currency IS NOT NULL AND fx_currency = 'HKD' AND fx_tendered IS NOT NULL AND fx_tendered > 0 AND fx_rate_ppm IS NOT NULL AND fx_rate_ppm > 0
   AND fx_worth IS NOT NULL AND fx_change IS NOT NULL AND fx_change >= 0 AND fx_worth >= amount + fx_change)
) NOT VALID;
COMMENT ON COLUMN tag_deposits.method IS '收的方式：cash 现金 / wechat 微信 / alipay 支付宝 / bank_card 银行卡 / wallet 会员储值 / on_account 挂账（只有团员结账离场自付的能挂，CX100，还没进钱箱）';
COMMENT ON COLUMN tag_deposits.carried IS 'CX100：照原方式转记——团员结账离场时用会员卡、挂账付的，团队最后一起结账时照原来的方式转到结账单（不退回原卡、不改收现金）；现金类与普通的储值预付为 false';
COMMENT ON COLUMN tag_deposits.ar_account_id IS 'CX100：团员结账离场时挂账的，挂到哪个协议单位（押着时占着它的额度，最后结账时才记成应收）；别的方式为空';
COMMENT ON COLUMN tag_deposits.fx_currency IS 'CX100：团员结账离场时收的是外币现金的币种（只有 HKD）；空 = 人民币';
COMMENT ON COLUMN tag_deposits.fx_tendered IS 'CX100：客人实给的港元（港仙），全部进钱箱；一笔港元付几张牌的只记在第一段预付上';
COMMENT ON COLUMN tag_deposits.fx_rate_ppm IS 'CX100：收款时的汇率快照：每 1 港元折多少人民币（百万分之一，920000 = 0.92）';
COMMENT ON COLUMN tag_deposits.fx_worth IS 'CX100：实给的港元折成人民币（分，向下取整）= 这一笔收款 + 找零；付几张牌的是整笔的';
COMMENT ON COLUMN tag_deposits.fx_change IS 'CX100：从钱箱找给客人的人民币（分）';

CREATE OR REPLACE FUNCTION yuzu_tag_deposit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '押金记录禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'held' AND NEW.status = 'refunded'
     AND (NEW.id, NEW.store_id, NEW.deposit_no, NEW.visit_id, NEW.method, NEW.amount, NEW.member_id, NEW.consumption_id, NEW.reason, NEW.ref,
          NEW.client_key, NEW.shift_id, NEW.business_date, NEW.staff_id, NEW.created_at, NEW.kind, NEW.payer_note, NEW.pay_tx_id, NEW.paid_in_checkout_id,
          NEW.round_off, NEW.carried, NEW.ar_account_id, NEW.fx_currency, NEW.fx_tendered, NEW.fx_rate_ppm, NEW.fx_worth, NEW.fx_change)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.store_id, OLD.deposit_no, OLD.visit_id, OLD.method, OLD.amount, OLD.member_id, OLD.consumption_id, OLD.reason, OLD.ref,
          OLD.client_key, OLD.shift_id, OLD.business_date, OLD.staff_id, OLD.created_at, OLD.kind, OLD.payer_note, OLD.pay_tx_id, OLD.paid_in_checkout_id,
          OLD.round_off, OLD.carried, OLD.ar_account_id, OLD.fx_currency, OLD.fx_tendered, OLD.fx_rate_ppm, OLD.fx_worth, OLD.fx_change) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '押金只能从押着改成已退，不能修改' USING ERRCODE = 'P0001';
END $$;

-- ② 应收：团员挂的账写是谁的（手牌号、团队主手牌）
ALTER TABLE ar_charges ADD COLUMN IF NOT EXISTS note text NOT NULL DEFAULT '';
ALTER TABLE ar_charges DROP CONSTRAINT IF EXISTS ar_charges_note_chk;
ALTER TABLE ar_charges ADD CONSTRAINT ar_charges_note_chk CHECK (char_length(note) <= 64) NOT VALID;
COMMENT ON COLUMN ar_charges.note IS 'CX100：这笔挂账的说明——团员结账离场时挂的写「团员 B8205 · 主手牌 B8191」；普通结账挂的为空串';

CREATE OR REPLACE FUNCTION yuzu_ar_charge_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION '挂账不能删除，反结账时作废' USING ERRCODE = 'P0001'; END IF;
  IF (NEW.account_id, NEW.checkout_id, NEW.payment_id, NEW.amount_cents, NEW.business_date, NEW.signer, NEW.created_by, NEW.created_at, NEW.note)
       IS DISTINCT FROM (OLD.account_id, OLD.checkout_id, OLD.payment_id, OLD.amount_cents, OLD.business_date, OLD.signer, OLD.created_by, OLD.created_at, OLD.note)
     OR OLD.status <> 'open' THEN
    RAISE EXCEPTION '挂账只能作废一次，别的不能改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

-- ③ 团购券：离场时抵了多少
ALTER TABLE visit_group_buys ADD COLUMN IF NOT EXISTS leave_cents bigint;
ALTER TABLE visit_group_buys DROP CONSTRAINT IF EXISTS visit_group_buys_leave_cents_chk;
ALTER TABLE visit_group_buys ADD CONSTRAINT visit_group_buys_leave_cents_chk CHECK (leave_cents IS NULL OR leave_cents BETWEEN 1 AND face_cents) NOT VALID;
COMMENT ON COLUMN visit_group_buys.leave_cents IS 'CX100：团员结账离场时这张券抵了他自己付的多少（分）；团队最后一起结账照这个数抵，不多抵主手牌的。空 = 没在离场时用过，照面值算';

CREATE OR REPLACE FUNCTION yuzu_group_buy_hold_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '团购券登记只追加，不能删除；请撤掉并写原因' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'active' THEN
      RAISE EXCEPTION '新登记的团购券必须是登记着的状态' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.store_id, NEW.visit_id, NEW.platform, NEW.code, NEW.deal_name, NEW.face_cents, NEW.cover_ticket, NEW.line_ids,
      NEW.verification_id, NEW.client_key, NEW.business_date, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.store_id, OLD.visit_id, OLD.platform, OLD.code, OLD.deal_name, OLD.face_cents, OLD.cover_ticket, OLD.line_ids,
      OLD.verification_id, OLD.client_key, OLD.business_date, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '团购券登记只能撤掉或结账，内容不能改' USING ERRCODE = 'P0001';
  END IF;
  -- CX100：团员离场时记下抵了多少——登记着时由空写成有值一次，这一次别的都不动；此外 leave_cents 不能变
  IF NEW.leave_cents IS DISTINCT FROM OLD.leave_cents THEN
    IF OLD.status = 'active' AND NEW.status = 'active' AND OLD.leave_cents IS NULL AND (to_jsonb(NEW) - 'leave_cents') = (to_jsonb(OLD) - 'leave_cents') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION '团购券离场时抵了多少只在离场那一刻记一次，不能改' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'active' AND NEW.status IN ('used', 'removed') THEN
    RETURN NEW;
  END IF;
  -- 反结账（同一个事务打开 yuzu.reopen）：结了账的回到登记，重新结账时再一起结
  IF OLD.status = 'used' AND NEW.status = 'active' AND NEW.checkout_id IS NULL AND NEW.group_buy_coupon_id IS NULL
     AND current_setting('yuzu.reopen', true) = 'on' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '团购券登记只能撤掉或结账，内容不能改' USING ERRCODE = 'P0001';
END $$;
