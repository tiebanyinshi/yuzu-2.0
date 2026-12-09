-- 收银台改版 ⑤b（店主 2026-12-07 CX30–CX37，docs/CASHIER_REVAMP.md 第 11 节）：外出在收银台、超时提醒按浴票。
--   · visit_tag_locks 加 keep_at（CX35：手牌放在哪，锁的时候填、打在保管条上，≤32 字；以前的记空串）与 due_notified_at
--     （CX34：限时外出到点不再自动解锁，每分钟的任务通知值班经理一次，记下通知的时刻防重复）。保护函数换成：
--     解锁照旧只能一次；还锁着的可以把 due_notified_at 从空填上一次；keep_at 与原来的几列一样不能改；
--   · visit_incidents.overtime_hours（8.1.17 的 12 / 24 / 72 小时三档）放宽为「12，或 24 的整数倍」（CX37：每到一张新浴票开始，
--     满 24、48、72……小时提醒一次；以前记的 12 小时那一条留着）；
--   · 新表 visit_overtime_dismissals（CX37：值班经理「取消本次提醒」，写原因；只追加，同一次来访同一张浴票只取消一次）；
--   · 操作编号与「确认作废」追加 overtime_dismiss（在当时的约束上追加，照 162 的写法）。
-- 新外键、CHECK 先 NOT VALID，938（不在事务里）再 VALIDATE 并建索引。
-- 风险已知：只加列（常量默认值，不重写表）、换一条 CHECK（只放宽）、换保护函数、建新表、在当时的约束上追加一种操作类型；旧数据都满足新约束。
-- 回滚：先 docs/rollback/938_away_keep_overtime_validate.down.sql，再 docs/rollback/937_away_keep_overtime.down.sql。

ALTER TABLE visit_tag_locks
  ADD COLUMN keep_at text NOT NULL DEFAULT '',
  ADD COLUMN due_notified_at timestamptz;
ALTER TABLE visit_tag_locks ADD CONSTRAINT visit_tag_locks_keep_at_chk CHECK (char_length(keep_at) <= 32) NOT VALID;
ALTER TABLE visit_tag_locks ADD CONSTRAINT visit_tag_locks_due_notified_chk CHECK (due_notified_at IS NULL OR lock_until IS NOT NULL) NOT VALID;
COMMENT ON COLUMN visit_tag_locks.keep_at IS '收银台改版 CX35：手牌放在哪（例如「前台抽屉 3」），锁的时候填、打在保管条上、外出清单里显示；CX35 以前锁的为空串';
COMMENT ON COLUMN visit_tag_locks.due_notified_at IS '收银台改版 CX34：限时外出到点（不自动解锁）通知值班经理的时刻；每把锁只通知一次。空 = 没到点、还没通知或不限时';
COMMENT ON COLUMN visit_tag_locks.lock_until IS '锁到几点（限时的不超过锁牌时刻 + 4 小时）；到点不自动解锁（CX34：变橙、通知值班经理一次）。空 = 不限时外出，只能人工解锁或结账时解锁';

CREATE OR REPLACE FUNCTION yuzu_visit_tag_lock_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION '锁牌记录只追加，不能删除'; END IF;
  IF OLD.released_at IS NOT NULL
     OR (NEW.id, NEW.store_id, NEW.visit_id, NEW.tag_id, NEW.locked_at, NEW.lock_until, NEW.reason, NEW.tag_deposit_id, NEW.client_key, NEW.locked_by, NEW.keep_at)
        IS DISTINCT FROM (OLD.id, OLD.store_id, OLD.visit_id, OLD.tag_id, OLD.locked_at, OLD.lock_until, OLD.reason, OLD.tag_deposit_id, OLD.client_key, OLD.locked_by, OLD.keep_at) THEN
    RAISE EXCEPTION '锁牌记录只能解锁一次，别的不能改';
  END IF;
  -- 解锁：解锁的三列从空到有，到点通知的时刻不跟着改
  IF NEW.released_at IS NOT NULL AND NEW.due_notified_at IS NOT DISTINCT FROM OLD.due_notified_at THEN
    RETURN NEW;
  END IF;
  -- 到点通知（CX34）：还锁着的，due_notified_at 从空填上一次
  IF NEW.released_at IS NULL AND NEW.released_by IS NULL AND NEW.release_kind IS NULL AND OLD.due_notified_at IS NULL AND NEW.due_notified_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '锁牌记录只能解锁一次、到点通知只记一次，别的不能改';
END $$;

-- 8.1.17 的约束是建列时写的，没起名：按表达式找出来换掉
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint
   WHERE conrelid = 'visit_incidents'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%overtime_hours%' AND pg_get_constraintdef(oid) LIKE '%72%';
  IF c IS NULL THEN RAISE EXCEPTION '找不到 visit_incidents 的 overtime_hours 三档约束'; END IF;
  EXECUTE format('ALTER TABLE visit_incidents DROP CONSTRAINT %I', c);
END $$;
ALTER TABLE visit_incidents ADD CONSTRAINT visit_incidents_overtime_hours_chk
  CHECK (overtime_hours IS NULL OR overtime_hours = 12 OR (overtime_hours >= 24 AND overtime_hours % 24 = 0)) NOT VALID;
COMMENT ON COLUMN visit_incidents.overtime_hours IS '超时提醒记的是哪一张浴票（收银台改版 CX37：满 24、48、72……小时各一条）；12 是 8.1.17 三档时记的';

CREATE TABLE visit_overtime_dismissals (
  id            bigserial PRIMARY KEY,
  store_id      bigint NOT NULL DEFAULT yuzu_store(),
  visit_id      bigint NOT NULL,
  hours         smallint NOT NULL,
  reason        text NOT NULL,
  incident_id   bigint,
  client_key    uuid NOT NULL,
  business_date date NOT NULL,
  created_by    bigint NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE visit_overtime_dismissals ADD CONSTRAINT visit_overtime_dismissals_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE visit_overtime_dismissals ADD CONSTRAINT visit_overtime_dismissals_visit_id_fkey FOREIGN KEY (visit_id) REFERENCES visits (id) NOT VALID;
ALTER TABLE visit_overtime_dismissals ADD CONSTRAINT visit_overtime_dismissals_incident_id_fkey FOREIGN KEY (incident_id) REFERENCES visit_incidents (id) NOT VALID;
ALTER TABLE visit_overtime_dismissals ADD CONSTRAINT visit_overtime_dismissals_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE visit_overtime_dismissals ADD CONSTRAINT visit_overtime_dismissals_hours_check CHECK (hours >= 24 AND hours % 24 = 0) NOT VALID;
ALTER TABLE visit_overtime_dismissals ADD CONSTRAINT visit_overtime_dismissals_reason_check CHECK (char_length(btrim(reason)) BETWEEN 2 AND 200) NOT VALID;
-- 同一次来访同一张浴票只取消一次；操作编号唯一（原样重提拿回这一行）
CREATE UNIQUE INDEX visit_overtime_dismissals_visit_hours_uq ON visit_overtime_dismissals (visit_id, hours);
CREATE UNIQUE INDEX visit_overtime_dismissals_client_key_uq ON visit_overtime_dismissals (client_key);
COMMENT ON TABLE visit_overtime_dismissals IS '收银台改版 CX37：值班经理「取消本次提醒」——这次来访这一张浴票（满 hours 小时开始的那张）的超时提醒不再标红，写原因、留经办人；只追加，下一张浴票开始时照旧提醒。没有金额列';
COMMENT ON COLUMN visit_overtime_dismissals.hours IS '取消的是满几小时开始的那一张浴票的提醒（24、48……）';
COMMENT ON COLUMN visit_overtime_dismissals.incident_id IS '那一张浴票的超时提醒（异常待办，visit_incidents kind = overtime）；取消时一并写处理结果。每分钟的任务还没记到时为空';
COMMENT ON COLUMN visit_overtime_dismissals.client_key IS '操作编号（idempotency_keys 的 overtime_dismiss）：同一次取消原样重提拿回这一行';

CREATE FUNCTION yuzu_visit_overtime_dismissal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '取消超时提醒的记录只追加，不能修改或删除';
END $$;
CREATE TRIGGER visit_overtime_dismissals_guard BEFORE UPDATE OR DELETE ON visit_overtime_dismissals FOR EACH ROW EXECUTE FUNCTION yuzu_visit_overtime_dismissal_guard();

DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression
    FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NULL THEN RAISE EXCEPTION '原操作类型约束不存在'; END IF;
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type = ''overtime_dismiss'') NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;
