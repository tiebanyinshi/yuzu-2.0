-- 团员结账收会员卡（店主 2026-12-18 CX100「四种都照普通结账开，只收这位团员自己付的部分」；细节 CX103 待确认，docs/PENDING_DECISIONS.md，
-- docs/CASHIER_REVAMP.md 第 15.10 节）：钱在团员离场时从卡里扣一次、写一张消费单，团队最后一起结账时一行储值账都不再写，结账单的收款行直接指着
-- 离场那张消费单。所以这样的预付最后记成「结账时已退」却没有撤销单——放宽 tag_deposits 的一条约束：
--   · 原来（530）：储值预付退了就一定有撤销单（refund_reversal_id），没退就一定没有；
--   · 现在：照原方式转记（carried）、结账时处理的可以没有撤销单。普通的储值押金、预付照旧，没退的照旧不许有撤销单。
-- 原约束建表时没起名，按内容找，不猜名字；找不到、新约束也不在就停下来。新约束先 NOT VALID，1142 再 VALIDATE。重复执行不报错、不多改。
-- 风险已知：只放宽一条 CHECK、改两句列注释；不加列、不改已有数据，已有的行都满足新约束。
-- 回滚：先 docs/rollback/1142_team_leave_wallet_carry_validate.down.sql，再 docs/rollback/1141_team_leave_wallet_carry.down.sql。

DO $$
DECLARE old_name text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'tag_deposits'::regclass AND conname = 'tag_deposits_reversal_chk') THEN RETURN; END IF;
  SELECT conname INTO old_name FROM pg_constraint
  WHERE conrelid = 'tag_deposits'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%refund_reversal_id IS NOT NULL%';
  IF old_name IS NULL THEN RAISE EXCEPTION 'tag_deposits 上找不到「储值预付退了就要有撤销单」那条约束（530），请先核对库结构'; END IF;
  EXECUTE format('ALTER TABLE tag_deposits DROP CONSTRAINT %I', old_name);
  ALTER TABLE tag_deposits ADD CONSTRAINT tag_deposits_reversal_chk CHECK (
    method <> 'wallet'
    OR (status = 'refunded') = (refund_reversal_id IS NOT NULL)
    OR (carried AND status = 'refunded' AND refund_kind IS NOT DISTINCT FROM 'checkout')
  ) NOT VALID;
END $$;

COMMENT ON COLUMN tag_deposits.refund_reversal_id IS '储值扣的押金退回原卡的那张撤销单；团员结账离场时刷会员卡付的（carried）最后转到结账单、没有退回卡里的为空，那张消费单由结账单的收款行指着（CX103）';
COMMENT ON COLUMN tag_deposits.carried IS 'CX100：照原方式转记——团员结账离场时用会员卡、挂账付的，团队最后一起结账时照原来的方式转到结账单（不退回原卡、不改收现金；会员卡的不再动储值账，1141）；现金类与普通的储值预付为 false';
