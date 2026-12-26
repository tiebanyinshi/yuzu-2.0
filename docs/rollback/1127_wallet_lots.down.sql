-- 回滚 1127_wallet_lots.sql：删掉储值批次、变动与几个新列，赠金批次的保护函数换回 012 那一版。
-- 已经有会员分好批时中止、什么都不改：批里记着花在哪笔充值上的赠金，删了以后退款金额再也算不回来。
-- consumptions.discount_saved 只是记录，删列不影响余额；没启用过的门店可以直接回滚。
-- 照倒序退：先 1134–1131（审批锁着的批有外键指着申请单）、1130、1129（退回明细有外键指着储值批次），再 1128，最后这一个；顺序不对数据库会拒绝，什么都不改。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM members WHERE wallet_lots_at IS NOT NULL) OR EXISTS (SELECT 1 FROM wallet_lots) THEN
    RAISE EXCEPTION '已经有会员的储值按每笔充值分好批，不能直接回滚：请先导出 wallet_lots 与 wallet_lot_moves 留底，再由开发核对怎么处理';
  END IF;
END $$;
DROP TRIGGER IF EXISTS members_wallet_lots_balance ON members;
DROP FUNCTION IF EXISTS yuzu_wallet_lots_balance_check();
CREATE OR REPLACE FUNCTION yuzu_bonus_lot_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'bonus_lots 禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.id <> OLD.id OR NEW.member_id <> OLD.member_id OR NEW.source <> OLD.source
     OR NEW.recharge_id IS DISTINCT FROM OLD.recharge_id OR NEW.amount <> OLD.amount
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'bonus_lots 只能修改剩余金额' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE bonus_lots DROP CONSTRAINT IF EXISTS bonus_lots_wallet_lot_id_fkey;
ALTER TABLE bonus_lots DROP COLUMN IF EXISTS wallet_lot_id;
ALTER TABLE members DROP COLUMN IF EXISTS wallet_lots_at;
ALTER TABLE consumptions DROP CONSTRAINT IF EXISTS consumptions_discount_saved_chk;
ALTER TABLE consumptions DROP COLUMN IF EXISTS discount_saved;
DROP TABLE IF EXISTS wallet_lot_moves;
DROP TABLE IF EXISTS wallet_lots;
DROP FUNCTION IF EXISTS yuzu_wallet_lot_guard();
DELETE FROM settings WHERE key = 'wallet_lots_from';
DELETE FROM schema_migrations WHERE version = '1127_wallet_lots.sql';
COMMIT;
