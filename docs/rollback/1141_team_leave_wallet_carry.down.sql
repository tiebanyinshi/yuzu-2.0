-- 回滚 1141_team_leave_wallet_carry.sql：储值预付退了就要有撤销单的约束换回 530 那一版，两句列注释换回去。
-- 已经有团员刷会员卡付、最后转到结账单的（没有撤销单）时中止、什么都不改：换回去的约束容不下这几行，旧代码的前台自检与那天的储值核对也会对不上。
-- 还押着、没一起结账的不挡这份脚本，但旧代码结不了这几个团（它会明确拒绝、不动钱）：退回代码以前先让这几个团一起结完账。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM tag_deposits WHERE method = 'wallet' AND status = 'refunded' AND refund_reversal_id IS NULL) THEN
    RAISE EXCEPTION '已经有团员结账刷会员卡付、转到结账单的预付（没有撤销单），回滚后约束容不下，请先导出留底并由开发核对怎么处理';
  END IF;
END $$;
ALTER TABLE tag_deposits DROP CONSTRAINT IF EXISTS tag_deposits_reversal_chk;
ALTER TABLE tag_deposits DROP CONSTRAINT IF EXISTS tag_deposits_check2;
ALTER TABLE tag_deposits ADD CONSTRAINT tag_deposits_check2 CHECK (method <> 'wallet' OR (status = 'refunded') = (refund_reversal_id IS NOT NULL));
COMMENT ON COLUMN tag_deposits.refund_reversal_id IS '储值扣的押金退回原卡的那张撤销单';
COMMENT ON COLUMN tag_deposits.carried IS 'CX100：照原方式转记——团员结账离场时用会员卡、挂账付的，团队最后一起结账时照原来的方式转到结账单（不退回原卡、不改收现金）；现金类与普通的储值预付为 false';
DELETE FROM schema_migrations WHERE version = '1141_team_leave_wallet_carry.sql';
COMMIT;
