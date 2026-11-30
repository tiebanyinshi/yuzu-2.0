-- 8.2.37 房态中心改造第五项（店主 2026-11-30《房态中心改造》，docs/V8237_ROOM_CENTER.md 第 5 节）：
--   5.1 轮钟先开房、暂不排技师（候排）：登记单可以先不挂钟单，记下候排的项目、档次、钟数；补排技师时再挂账、派钟，钟单补到登记单上（只能从空补一次）。
--   5.2 技师到房核对手牌：房态中心开房、补排、同一工位加项目派出的钟单记「要到房核对」，技师当面核对、自己填对手牌号才开始计时；
--       填错的拦下、记一条异常（前台、管理端看得到，处理后标已处理）。
-- 风险已知：登记单的钟单列改成可空（有钟单或有候排项目二选一），登记单护栏照旧（钟单只能从空补一次）；钟单加两列（默认 false / 空，
-- 已有的钟单不受影响）；新建一张只追加的核对记录表；房间事件的类型约束追加 assign。回滚见 docs/rollback/775_room_await_tag_check.down.sql。

ALTER TABLE room_registrations ALTER COLUMN session_id DROP NOT NULL;
ALTER TABLE room_registrations
  ADD COLUMN pending_item_id bigint REFERENCES service_items (id),
  ADD COLUMN pending_tier text CHECK (pending_tier IN ('standard', 'professional', 'premium')),
  ADD COLUMN pending_quantity integer CHECK (pending_quantity BETWEEN 1 AND 9);
ALTER TABLE room_registrations ADD CONSTRAINT room_registrations_session_or_pending CHECK (session_id IS NOT NULL OR pending_item_id IS NOT NULL);
CREATE INDEX room_registrations_pending_item_idx ON room_registrations (pending_item_id) WHERE pending_item_id IS NOT NULL;
COMMENT ON COLUMN room_registrations.pending_item_id IS '候排（迁移 775）：先开房、暂不排技师时客人要做的项目；补排技师后照样留着（钟单记在 session_id）';

CREATE OR REPLACE FUNCTION yuzu_room_registration_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '登记单不能删除' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION '登记单已结束，不能再改' USING ERRCODE = 'P0001';
  END IF;
  -- 钟单：候排的登记单（空）补排技师时补上一次；补上以后与原来一样不能改
  IF NEW.visit_id <> OLD.visit_id OR (OLD.session_id IS NOT NULL AND NEW.session_id IS DISTINCT FROM OLD.session_id) OR NEW.open_key <> OLD.open_key
     OR NEW.opened_at <> OLD.opened_at OR NEW.opened_by <> OLD.opened_by OR NEW.store_id <> OLD.store_id
     OR NEW.seller_no <> OLD.seller_no OR NEW.seller_name <> OLD.seller_name
     OR NEW.pending_item_id IS DISTINCT FROM OLD.pending_item_id OR NEW.pending_tier IS DISTINCT FROM OLD.pending_tier
     OR NEW.pending_quantity IS DISTINCT FROM OLD.pending_quantity THEN
    RAISE EXCEPTION '登记单的客人、钟单、候排项目、出单员与登记时刻不能改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE technician_sessions
  ADD COLUMN tag_check boolean NOT NULL DEFAULT false,
  ADD COLUMN tag_checked_at timestamptz;
COMMENT ON COLUMN technician_sessions.tag_check IS '要技师到房核对手牌（迁移 775）：核对通过（tag_checked_at）才能开始计时';

CREATE TABLE room_tag_checks (
  id           bigserial PRIMARY KEY,
  store_id     bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  session_id   bigint NOT NULL REFERENCES technician_sessions (id),
  space_id     bigint REFERENCES spaces (id),
  visit_id     bigint NOT NULL REFERENCES visits (id),
  -- 钟单的客人手牌号与技师填的（当时的快照）
  expected_tag text NOT NULL CHECK (char_length(expected_tag) BETWEEN 1 AND 16),
  entered_tag  text NOT NULL CHECK (char_length(entered_tag) BETWEEN 1 AND 16),
  ok           boolean NOT NULL,
  staff_id     bigint NOT NULL REFERENCES staff (id),
  at           timestamptz NOT NULL DEFAULT now(),
  -- 异常（填错）的处理：前台核实后标已处理
  handled_at   timestamptz,
  handled_by   bigint REFERENCES staff (id),
  handled_note text CHECK (char_length(handled_note) <= 100),
  CHECK (NOT ok OR handled_at IS NULL),
  CHECK ((handled_at IS NULL) = (handled_by IS NULL))
);
CREATE INDEX room_tag_checks_open_idx ON room_tag_checks (store_id, at) WHERE NOT ok AND handled_at IS NULL;
CREATE INDEX room_tag_checks_session_idx ON room_tag_checks (session_id);
CREATE INDEX room_tag_checks_space_idx ON room_tag_checks (space_id) WHERE space_id IS NOT NULL;
CREATE INDEX room_tag_checks_visit_idx ON room_tag_checks (visit_id);
COMMENT ON TABLE room_tag_checks IS '技师到房核对手牌（迁移 775）：每次核对一行，填错的是异常，前台处理后标已处理';

-- 只追加：核对结果不能改，异常只能标一次已处理；不能删
CREATE FUNCTION yuzu_room_tag_check_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '核对记录不能删除' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.handled_at IS NOT NULL OR NEW.session_id <> OLD.session_id OR NEW.visit_id <> OLD.visit_id OR NEW.expected_tag <> OLD.expected_tag
     OR NEW.entered_tag <> OLD.entered_tag OR NEW.ok <> OLD.ok OR NEW.staff_id <> OLD.staff_id OR NEW.at <> OLD.at OR NEW.store_id <> OLD.store_id
     OR NEW.space_id IS DISTINCT FROM OLD.space_id THEN
    RAISE EXCEPTION '核对记录只能标一次已处理' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER room_tag_checks_guard BEFORE UPDATE OR DELETE ON room_tag_checks
  FOR EACH ROW EXECUTE FUNCTION yuzu_room_tag_check_guard();

ALTER TABLE space_room_events DROP CONSTRAINT space_room_events_kind_check;
ALTER TABLE space_room_events ADD CONSTRAINT space_room_events_kind_check
  CHECK (kind IN ('register', 'move_out', 'move_in', 'checkout', 'extend', 'merge', 'unmerge', 'dirty', 'cleaned', 'maintenance', 'restore',
                  'revoke', 'backfill', 'room_fee', 'add_item', 'goods', 'wormhole_in', 'wormhole_out', 'assign', 'tag_check'));
