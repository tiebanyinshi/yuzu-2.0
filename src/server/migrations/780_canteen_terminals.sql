-- 8.2.43 饭堂门口的扫码终端（店主 2026-11-30，docs/V8243_CANTEEN_TERMINAL.md）：
-- 门店系统上的终端专用扫码页，用设备钥匙登录、只能核餐（饭堂网页与饭堂账号停用以后，门口那台商米收银机靠它扫员工的饭卡码）。
-- 后台登记终端，拿一次性的配对码在终端上换一把设备钥匙（库里只存 sha256）；打卡记录的登记人可以是终端（记「终端：某某」）。

CREATE TABLE canteen_terminals (
  id              bigserial PRIMARY KEY,
  name            text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 30),
  -- 设备钥匙（配对后才有）与配对码：都只存 sha256；重新配对时换新，旧钥匙随之作废
  key_hash        text UNIQUE,
  pair_code_hash  text UNIQUE,
  pair_expires_at timestamptz,
  -- 登记时的操作编号：回复没收到时原样重提，认得是同一台（给一个新的配对码），不会多登记一台
  create_key      uuid NOT NULL UNIQUE,
  created_by      bigint NOT NULL REFERENCES staff (id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  paired_at       timestamptz,
  last_seen_at    timestamptz,
  revoked_at      timestamptz,
  revoked_by      bigint REFERENCES staff (id),
  CHECK ((pair_code_hash IS NULL) = (pair_expires_at IS NULL)),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE INDEX canteen_terminals_created_by_idx ON canteen_terminals (created_by);
CREATE INDEX canteen_terminals_revoked_by_idx ON canteen_terminals (revoked_by);
COMMENT ON TABLE canteen_terminals IS '饭堂门口的扫码终端（迁移 780）：设备钥匙登录、只能核餐；配对码、设备钥匙只存 sha256';

-- 打卡记录：登记人是饭堂负责人（recorder_id）或终端（terminal_id），二选一
ALTER TABLE canteen_checkins ALTER COLUMN recorder_id DROP NOT NULL;
ALTER TABLE canteen_checkins ADD COLUMN terminal_id bigint;
ALTER TABLE canteen_checkins ADD CONSTRAINT canteen_checkins_terminal_id_fkey FOREIGN KEY (terminal_id) REFERENCES canteen_terminals (id) NOT VALID;
ALTER TABLE canteen_checkins VALIDATE CONSTRAINT canteen_checkins_terminal_id_fkey;
ALTER TABLE canteen_checkins ADD CONSTRAINT canteen_checkins_recorder_or_terminal CHECK ((recorder_id IS NULL) <> (terminal_id IS NULL)) NOT VALID;
ALTER TABLE canteen_checkins VALIDATE CONSTRAINT canteen_checkins_recorder_or_terminal;
CREATE INDEX canteen_checkins_terminal_idx ON canteen_checkins (terminal_id) WHERE terminal_id IS NOT NULL;
COMMENT ON COLUMN canteen_checkins.terminal_id IS '在饭堂门口终端上扫的（迁移 780）：哪台终端；与 recorder_id（负责人）二选一';

-- 打卡记录的保护照旧（不能删、只能撤销），终端这一列也不许改
CREATE OR REPLACE FUNCTION yuzu_canteen_checkin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '打卡记录禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.voided_at IS NOT NULL THEN
    RAISE EXCEPTION '已撤销的打卡记录不可修改' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.employee_id, NEW.emp_no, NEW.employee_name, NEW.department_name, NEW.meal_date, NEW.meal, NEW.method,
      NEW.note, NEW.scanned_at, NEW.recorded_at, NEW.recorder_id, NEW.recorder_name, NEW.client_key, NEW.terminal_id)
     IS DISTINCT FROM (OLD.id, OLD.employee_id, OLD.emp_no, OLD.employee_name, OLD.department_name, OLD.meal_date, OLD.meal, OLD.method,
      OLD.note, OLD.scanned_at, OLD.recorded_at, OLD.recorder_id, OLD.recorder_name, OLD.client_key, OLD.terminal_id) THEN
    RAISE EXCEPTION '打卡记录只能撤销，其他内容不可修改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
