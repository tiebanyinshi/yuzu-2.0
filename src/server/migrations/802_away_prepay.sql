-- 8.3.28 收银台「防逃单：预付当前消费」与不限时外出锁牌（店主 2026-12-03《发卡台与收银台优化 PRD》I05，D1；docs/CASHIER_V8326.md 第 9 节）：
--   · tag_deposits 加 kind（deposit 押金 / current_bill_prepay 预付当前消费 / group_master_prepay 团队主牌预付，I09 用）与 payer_note
--     （谁付的，例如「由 A8075 代付当前消费」）；只追加的保护函数把这两列加进不可改的那一组；
--   · visit_tag_locks：lock_until 可空（= 不限时外出，只能人工解锁或结账时解锁，绝不自动解锁）；tag_deposit_id 可空（当前消费为 ¥0 时只锁牌不收钱）；
--     原来「最多 4 小时」的约束改成「限时的最多 4 小时，不限时的不填」；
--   · visit_incidents 加一种系统记的「外出逾期」（away_overdue）：不限时外出满 4 / 20 / 24 小时各记一条（记着哪一把锁、哪一级），
--     照 199 超时提醒的写法（kind 约束在当时的表达式上 OR、部分唯一索引兜底）。
-- 新外键与 CHECK 先 NOT VALID，803（不在事务里）再 VALIDATE 并建索引。
-- 风险已知：只加列（常量默认值，不重写表）、放宽两列的非空、换一条 CHECK、换保护函数；旧数据都满足新约束。回滚：docs/rollback/802_away_prepay.down.sql。

ALTER TABLE tag_deposits
  ADD COLUMN kind text NOT NULL DEFAULT 'deposit',
  ADD COLUMN payer_note text NOT NULL DEFAULT '';
ALTER TABLE tag_deposits ADD CONSTRAINT tag_deposits_kind_chk CHECK (kind IN ('deposit', 'current_bill_prepay', 'group_master_prepay')) NOT VALID;
ALTER TABLE tag_deposits ADD CONSTRAINT tag_deposits_payer_note_chk CHECK (char_length(payer_note) <= 64) NOT VALID;
COMMENT ON COLUMN tag_deposits.kind IS '8.3.28 I05：deposit 押金 / current_bill_prepay 预付当前消费（防逃单，按此刻应收收）/ group_master_prepay 团队主牌先离场的预付（I09）；结账时都照押金抵扣';
COMMENT ON COLUMN tag_deposits.payer_note IS '8.3.28 I05：谁付的（例如「由 A8075 代付当前消费」），打在预付确认单上；不填为空串';

CREATE OR REPLACE FUNCTION yuzu_tag_deposit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '押金记录禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'held' AND NEW.status = 'refunded'
     AND (NEW.id, NEW.store_id, NEW.deposit_no, NEW.visit_id, NEW.method, NEW.amount, NEW.member_id, NEW.consumption_id, NEW.reason, NEW.ref,
          NEW.client_key, NEW.shift_id, NEW.business_date, NEW.staff_id, NEW.created_at, NEW.kind, NEW.payer_note)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.store_id, OLD.deposit_no, OLD.visit_id, OLD.method, OLD.amount, OLD.member_id, OLD.consumption_id, OLD.reason, OLD.ref,
          OLD.client_key, OLD.shift_id, OLD.business_date, OLD.staff_id, OLD.created_at, OLD.kind, OLD.payer_note) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '押金只能从押着改成已退，不能修改' USING ERRCODE = 'P0001';
END $$;

ALTER TABLE visit_tag_locks ALTER COLUMN lock_until DROP NOT NULL;
ALTER TABLE visit_tag_locks ALTER COLUMN tag_deposit_id DROP NOT NULL;
-- 原来没起名的「锁到几点在锁牌以后、最多 4 小时」那一条，按表达式找出来换掉
DO $$
DECLARE
  c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint
   WHERE conrelid = 'visit_tag_locks'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%04:00:00%';
  IF c IS NULL THEN
    RAISE EXCEPTION '找不到 visit_tag_locks 的 4 小时约束';
  END IF;
  EXECUTE format('ALTER TABLE visit_tag_locks DROP CONSTRAINT %I', c);
END $$;
ALTER TABLE visit_tag_locks ADD CONSTRAINT visit_tag_locks_until_chk
  CHECK (lock_until IS NULL OR (lock_until > locked_at AND lock_until <= locked_at + interval '4 hours')) NOT VALID;
COMMENT ON COLUMN visit_tag_locks.lock_until IS '到这个时刻自动解锁（限时的不超过锁牌时刻 + 4 小时）；空 = 不限时外出（8.3.28 I05），只能人工解锁或结账时解锁';
COMMENT ON COLUMN visit_tag_locks.tag_deposit_id IS '锁牌前收的预售 / 预付当前消费（手牌押金），结账时照押金抵扣；空 = 当前消费为 ¥0、只锁牌不收钱（8.3.28 I05）';

ALTER TABLE visit_incidents
  ADD COLUMN away_lock_id bigint,
  ADD COLUMN away_hours smallint;
COMMENT ON COLUMN visit_incidents.away_lock_id IS '外出逾期（8.3.28 I05，away_overdue）：哪一把不限时的外出锁';
COMMENT ON COLUMN visit_incidents.away_hours IS '外出逾期：满几小时的那一级（4 / 20 / 24）';
ALTER TABLE visit_incidents ADD CONSTRAINT visit_incidents_away_lock_id_fkey FOREIGN KEY (away_lock_id) REFERENCES visit_tag_locks (id) NOT VALID;
ALTER TABLE visit_incidents ADD CONSTRAINT visit_incidents_away_hours_chk CHECK (away_hours IS NULL OR away_hours IN (4, 20, 24)) NOT VALID;
ALTER TABLE visit_incidents ADD CONSTRAINT visit_incidents_away_overdue_chk
  CHECK ((kind = 'away_overdue') = (away_lock_id IS NOT NULL AND away_hours IS NOT NULL)) NOT VALID;
DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression
    FROM pg_constraint WHERE conrelid = 'visit_incidents'::regclass AND conname = 'visit_incidents_kind_check';
  IF expression IS NULL THEN
    RAISE EXCEPTION '找不到 visit_incidents_kind_check 约束';
  END IF;
  ALTER TABLE visit_incidents DROP CONSTRAINT visit_incidents_kind_check;
  EXECUTE format('ALTER TABLE visit_incidents ADD CONSTRAINT visit_incidents_kind_check CHECK ((%s) OR kind = ''away_overdue'') NOT VALID', expression);
END $$;
