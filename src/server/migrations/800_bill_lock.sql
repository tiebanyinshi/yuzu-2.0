-- 8.3.27 收银台「结账锁单」（店主 2026-12-03《发卡台与收银台优化 PRD》I04，D2；docs/CASHIER_V8326.md 第 6 节）：
-- 客人核对过预打单以后，收银员把这几张手牌的账单锁住，锁着期间不能再挂账、转单、作废、打折、改票种（防止核对以后账单又变）；
-- 结账时在同一个事务里自动解开，收银员也能填原因手动解锁。锁不另建表，记在来访上（锁的人、时间、原因），锁和解锁都记审计。
-- 操作编号与「确认作废」加 bill_lock、bill_unlock（照 162 的写法，读出当时的约束再 OR 上）。
-- 新外键、CHECK、操作编号的类型约束先 NOT VALID，801（不在事务里）再 VALIDATE 并建索引（AGENTS 库结构规范）。
-- 风险已知：只加可空列、加约束，不改旧数据；来访的保护触发器不用动（这三列不在不可改的那一组里）。
-- 回滚：docs/rollback/800_bill_lock.down.sql。

ALTER TABLE visits
  ADD COLUMN bill_locked_at timestamptz,
  ADD COLUMN bill_locked_by bigint,
  ADD COLUMN bill_lock_reason text;

COMMENT ON COLUMN visits.bill_locked_at IS '结账锁单（8.3.27 I04）：什么时候锁的；空 = 没锁。锁着不能挂账、转单、作废、打折、改票种，结账时自动解开';
COMMENT ON COLUMN visits.bill_locked_by IS '结账锁单：谁锁的（员工）';
COMMENT ON COLUMN visits.bill_lock_reason IS '结账锁单：锁的原因（可空，例如「客人已核对预打单」）';

ALTER TABLE visits ADD CONSTRAINT visits_bill_locked_by_fkey FOREIGN KEY (bill_locked_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE visits ADD CONSTRAINT visits_bill_lock_pair_chk
  CHECK ((bill_locked_at IS NULL) = (bill_locked_by IS NULL) AND (bill_locked_at IS NOT NULL OR bill_lock_reason IS NULL)) NOT VALID;
ALTER TABLE visits ADD CONSTRAINT visits_bill_lock_reason_chk CHECK (bill_lock_reason IS NULL OR char_length(bill_lock_reason) <= 60) NOT VALID;

DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression
      FROM pg_constraint
     WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NULL THEN
      RAISE EXCEPTION '找不到 %.%_op_type_check 约束', t, t;
    END IF;
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''bill_lock'', ''bill_unlock'')) NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;
