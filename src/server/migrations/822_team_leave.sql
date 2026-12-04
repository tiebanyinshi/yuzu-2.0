-- 8.3.39 团队接待（下）：团队成员先离场、部分自付分账、主手牌先离场收预付（店主 2026-12-03《发卡台与收银台优化 PRD》I09 / Package 5；
-- docs/CASHIER_V8326.md 第 31 节）：
--   · 来访加 team_left_at、team_left_by：团队的人先走（全部挂主的直接走；部分自付的先把自付那部分收成预付；主手牌先走的收全团预付），
--     记下谁在几点办的离场。离场以后这张手牌的账单锁住（不能再挂账、改票种），门票计到离场那一刻（写 ticket_end_at），
--     手牌照旧挂在这个团的同行组里，等最后一起结账时一并结清、预付照押金抵扣；
--   · 来访保护函数 yuzu_visit_guard：照 017 那一版，多两条——离场的两列写上以后不能再改；ticket_end_at 除了反结账，
--     只在办离场的事务里（set_config yuzu.team_leave = on）随离场时刻写一次，且必须等于离场时刻；
--   · 操作编号与「确认作废」的类型约束加 team_leave（在当时的约束上追加，写法见 162 / 814）。
-- 旧表新加的外键、约束先 NOT VALID，823（不在事务里）再 VALIDATE 并建索引。
-- 风险已知：来访加两列（都没有默认值，不重写表）；换掉来访保护函数（不离场时与 017 那一版完全一样）。
-- 回滚：docs/rollback/822_team_leave.down.sql（先执行 823 的）。

ALTER TABLE visits ADD COLUMN IF NOT EXISTS team_left_at timestamptz;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS team_left_by bigint;
ALTER TABLE visits ADD CONSTRAINT visits_team_left_by_fkey FOREIGN KEY (team_left_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE visits ADD CONSTRAINT visits_team_left_check
  CHECK ((team_left_at IS NULL) = (team_left_by IS NULL) AND (team_left_at IS NULL OR ticket_end_at = team_left_at)) NOT VALID;
COMMENT ON COLUMN visits.team_left_at IS '8.3.39 I09：团队成员先离场的时刻（门票计到这一刻；手牌照旧挂在团里，最后一起结账）；没先走的为空';
COMMENT ON COLUMN visits.team_left_by IS '8.3.39 I09：办离场的员工';

CREATE OR REPLACE FUNCTION yuzu_visit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '来访记录禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.visit_no, NEW.bill_id, NEW.business_date, NEW.checked_in_at, NEW.checked_in_by, NEW.checkin_key)
     IS DISTINCT FROM (OLD.id, OLD.visit_no, OLD.bill_id, OLD.business_date, OLD.checked_in_at, OLD.checked_in_by, OLD.checkin_key) THEN
    RAISE EXCEPTION '来访编号与开牌信息不可修改' USING ERRCODE = 'P0001';
  END IF;
  -- 8.3.39：团队成员离场记下以后不再改
  IF OLD.team_left_at IS NOT NULL AND (NEW.team_left_at, NEW.team_left_by) IS DISTINCT FROM (OLD.team_left_at, OLD.team_left_by) THEN
    RAISE EXCEPTION '团队成员的离场记录不可修改' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'settled' AND NEW.status = 'open' AND NEW.closed_at IS NULL AND NEW.closed_by IS NULL
     AND (NEW.tag_id, NEW.zone, NEW.member_id, NEW.group_id, NEW.ticket_type_id, NEW.ticket_price_12h, NEW.ticket_price_24h)
         IS NOT DISTINCT FROM (OLD.tag_id, OLD.zone, OLD.member_id, OLD.group_id, OLD.ticket_type_id, OLD.ticket_price_12h, OLD.ticket_price_24h)
     AND NEW.ticket_end_at IS NOT NULL AND (OLD.ticket_end_at IS NULL OR NEW.ticket_end_at = OLD.ticket_end_at)
     AND current_setting('yuzu.reopen', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION '已离店或已撤销的来访不可修改' USING ERRCODE = 'P0001';
  END IF;
  -- 8.3.39：团队成员离场只在收银台办离场的事务里写，门票同时计到离场那一刻（写一次）
  IF OLD.team_left_at IS NULL AND NEW.team_left_at IS NOT NULL THEN
    IF current_setting('yuzu.team_leave', true) IS DISTINCT FROM 'on' OR OLD.ticket_end_at IS NOT NULL OR NEW.ticket_end_at IS DISTINCT FROM NEW.team_left_at THEN
      RAISE EXCEPTION '团队成员离场只能在收银台办理' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.ticket_end_at IS DISTINCT FROM OLD.ticket_end_at THEN
    RAISE EXCEPTION '门票计到的时间只能在反结账时写入' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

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
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''team_leave'')) NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;
