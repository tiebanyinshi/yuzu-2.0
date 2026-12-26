-- 回滚 1137_team_leave_tenders.sql：删掉团员结账四种付款要的列与约束，三个保护函数换回 935、101、814 那一版，收款方式去掉挂账。
-- 已经有数据时中止、什么都不改：港元预付删了列，交班的应有港元与人民币就对不上；照原方式转记（会员卡、挂账）的预付旧代码不认，
-- 会把会员卡那笔退回原卡、挂账那笔结不了；挂账说明、团购券离场时抵的数删了就没了。
-- 要回滚的：先让这几个团一起结完账，导出留底，再由开发核对怎么处理这几条；只押着、没用过这几种的不受影响。
BEGIN;
DO $$
DECLARE expression text;
BEGIN
  IF EXISTS (SELECT 1 FROM tag_deposits WHERE carried OR method = 'on_account' OR ar_account_id IS NOT NULL) THEN
    RAISE EXCEPTION '已经有团员结账用会员卡、挂账付的预付，回滚前请先让这几个团一起结完账、导出留底并手动处理';
  END IF;
  IF EXISTS (SELECT 1 FROM tag_deposits WHERE fx_currency IS NOT NULL) THEN
    RAISE EXCEPTION '已经有团员结账收港元的预付，回滚后交班的应有港元与人民币会对不上，请先导出留底并手动处理';
  END IF;
  IF EXISTS (SELECT 1 FROM visit_group_buys WHERE leave_cents IS NOT NULL) OR EXISTS (SELECT 1 FROM ar_charges WHERE note <> '') THEN
    RAISE EXCEPTION '已经有团员离场时用掉的团购券或写了说明的挂账，回滚前请先导出留底并手动处理';
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint
  WHERE conrelid = 'tag_deposits'::regclass AND conname = 'tag_deposits_method_check';
  IF expression IS NULL OR position(' OR (method = ''on_account''::text)' IN expression) = 0 THEN
    RAISE EXCEPTION '约束里找不到 1137 追加的 on_account，请手动核对 tag_deposits_method_check';
  END IF;
  ALTER TABLE tag_deposits DROP CONSTRAINT tag_deposits_method_check;
  EXECUTE format('ALTER TABLE tag_deposits ADD CONSTRAINT tag_deposits_method_check CHECK (%s)', replace(expression, ' OR (method = ''on_account''::text)', ''));
END $$;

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

CREATE OR REPLACE FUNCTION yuzu_ar_charge_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION '挂账不能删除，反结账时作废' USING ERRCODE = 'P0001'; END IF;
  IF (NEW.account_id, NEW.checkout_id, NEW.payment_id, NEW.amount_cents, NEW.business_date, NEW.signer, NEW.created_by, NEW.created_at)
       IS DISTINCT FROM (OLD.account_id, OLD.checkout_id, OLD.payment_id, OLD.amount_cents, OLD.business_date, OLD.signer, OLD.created_by, OLD.created_at)
     OR OLD.status <> 'open' THEN
    RAISE EXCEPTION '挂账只能作废一次，别的不能改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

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

-- 约束随列一起删掉（只引用这一份加的列的 CHECK 与外键）
ALTER TABLE tag_deposits DROP CONSTRAINT IF EXISTS tag_deposits_fx_chk;
ALTER TABLE tag_deposits DROP CONSTRAINT IF EXISTS tag_deposits_account_chk;
ALTER TABLE tag_deposits DROP CONSTRAINT IF EXISTS tag_deposits_carried_chk;
ALTER TABLE tag_deposits DROP CONSTRAINT IF EXISTS tag_deposits_ar_account_id_fkey;
ALTER TABLE tag_deposits DROP COLUMN IF EXISTS carried, DROP COLUMN IF EXISTS ar_account_id, DROP COLUMN IF EXISTS fx_currency, DROP COLUMN IF EXISTS fx_tendered,
  DROP COLUMN IF EXISTS fx_rate_ppm, DROP COLUMN IF EXISTS fx_worth, DROP COLUMN IF EXISTS fx_change;
ALTER TABLE ar_charges DROP COLUMN IF EXISTS note;
ALTER TABLE visit_group_buys DROP COLUMN IF EXISTS leave_cents;
COMMENT ON COLUMN tag_deposits.method IS '收的方式：cash 现金 / wechat 微信 / alipay 支付宝 / bank_card 银行卡 / wallet 会员储值';
DELETE FROM schema_migrations WHERE version = '1137_team_leave_tenders.sql';
COMMIT;
