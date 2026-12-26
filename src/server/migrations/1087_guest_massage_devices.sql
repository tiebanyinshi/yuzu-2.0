-- 对客按摩双 APK（包房按摩 / 休息按摩）改成「设备钥匙认电视、后台用终端号绑定」（店主 2026-12-23，设计见 docs/ROOM_TERMINAL.md 第 11 节，GM10–GM14）：
--   客房电视上的 APK 不再用终端号账号登录（登录会话 12 小时不用就过期、Cookie 48 小时不续，客人不点开 APK 就会掉线）；
--   每只 APK 第一次打开时领一把设备钥匙（只放在那台电视 APK 的 Cookie 里，库里只存 sha256）和一个 6 位终端号，
--   管理员在后台输入电视上显示的终端号、手动选位置（房间 / 床位）绑定。之后这只 APK 凭钥匙认出位置，不用登录、不会因为久不打开掉线。
--   电视的 IP 由路由器自动分配、开关机会变（门店 2026-12-23 实测），所以不按 IP 认，只记下来源地址给后台核对。
--   guest_massage_devices：每只 APK 一行。待绑（pending）时有终端号与过期时刻；绑上（bound）时记位置、谁绑的与绑定的操作编号；
--   解绑、重新领号（ended）只改状态，历史留着。终端号是给人看的（电视上明着显示），不是凭证，所以存原文；凭证是设备钥匙，只存摘要。
--   下单、解锁照旧挂在这间房在用的 room_terminals 那一行上（外键不变）；位置上还没有终端时，绑定时用本店的终端号账号建一行。
-- 外键、CHECK 先 NOT VALID，1088 再 VALIDATE；外键各建索引。
-- 风险已知：只建一张新表，不改已有表和数据；旧版本代码不读这张表，回滚到上一版照旧按登录认。
-- 回滚：先 docs/rollback/1088_guest_massage_devices_validate.down.sql，再 docs/rollback/1087_guest_massage_devices.down.sql（已有绑过的设备时中止）。

CREATE TABLE guest_massage_devices (
  id              bigserial PRIMARY KEY,
  store_id        bigint NOT NULL DEFAULT yuzu_store(),
  mode            text NOT NULL,
  key_hash        text NOT NULL,
  status          text NOT NULL DEFAULT 'pending',
  pair_code       text,
  pair_expires_at timestamptz,
  space_id        bigint,
  bind_key        uuid,
  bound_by        bigint,
  bound_at        timestamptz,
  first_ip        text NOT NULL DEFAULT '',
  last_ip         text NOT NULL DEFAULT '',
  user_agent      text NOT NULL DEFAULT '',
  last_seen_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  ended_by        bigint,
  ended_at        timestamptz,
  end_reason      text NOT NULL DEFAULT ''
);

ALTER TABLE guest_massage_devices ADD CONSTRAINT guest_massage_devices_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE guest_massage_devices ADD CONSTRAINT guest_massage_devices_space_id_fkey FOREIGN KEY (space_id) REFERENCES spaces (id) NOT VALID;
ALTER TABLE guest_massage_devices ADD CONSTRAINT guest_massage_devices_bound_by_fkey FOREIGN KEY (bound_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE guest_massage_devices ADD CONSTRAINT guest_massage_devices_ended_by_fkey FOREIGN KEY (ended_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE guest_massage_devices ADD CONSTRAINT guest_massage_devices_mode_chk CHECK (mode IN ('room', 'lounge')) NOT VALID;
ALTER TABLE guest_massage_devices ADD CONSTRAINT guest_massage_devices_status_chk CHECK (status IN ('pending', 'bound', 'ended')) NOT VALID;
ALTER TABLE guest_massage_devices ADD CONSTRAINT guest_massage_devices_key_hash_chk CHECK (key_hash ~ '^[0-9a-f]{64}$') NOT VALID;
-- 终端号：6 位，去掉容易看错的 0 / 1 / I / L / O；只在待绑时有，且一定带过期时刻
ALTER TABLE guest_massage_devices ADD CONSTRAINT guest_massage_devices_pair_code_chk CHECK (pair_code IS NULL OR pair_code ~ '^[2-9A-HJKMNP-Z]{6}$') NOT VALID;
ALTER TABLE guest_massage_devices ADD CONSTRAINT guest_massage_devices_pair_chk
  CHECK ((status = 'pending') = (pair_code IS NOT NULL) AND (pair_code IS NULL) = (pair_expires_at IS NULL)) NOT VALID;
-- 绑过的一定有位置、绑定人、时刻与操作编号（解绑以后照旧留着）；在用的（bound）一定绑过
ALTER TABLE guest_massage_devices ADD CONSTRAINT guest_massage_devices_bind_chk
  CHECK (
    (space_id IS NULL) = (bound_at IS NULL) AND (bound_at IS NULL) = (bound_by IS NULL) AND (bound_at IS NULL) = (bind_key IS NULL)
    AND (status <> 'bound' OR bound_at IS NOT NULL)
  ) NOT VALID;
ALTER TABLE guest_massage_devices ADD CONSTRAINT guest_massage_devices_end_chk CHECK ((status = 'ended') = (ended_at IS NOT NULL)) NOT VALID;
ALTER TABLE guest_massage_devices ADD CONSTRAINT guest_massage_devices_text_chk
  CHECK (char_length(first_ip) <= 64 AND char_length(last_ip) <= 64 AND char_length(user_agent) <= 200 AND char_length(end_reason) <= 40) NOT VALID;

CREATE UNIQUE INDEX guest_massage_devices_key_hash_uq ON guest_massage_devices (key_hash);
-- 终端号全公司唯一：领号时电视还不知道自己在哪家店（store_id 先记默认门店），后台绑定时才改成绑定人所在的门店
CREATE UNIQUE INDEX guest_massage_devices_pair_code_uq ON guest_massage_devices (pair_code) WHERE pair_code IS NOT NULL;
CREATE UNIQUE INDEX guest_massage_devices_bind_key_uq ON guest_massage_devices (bind_key) WHERE bind_key IS NOT NULL;
-- 一个位置同一种 APK 同时只有一台在用（同一台电视上的包房按摩、休息按摩可以各绑一只）
CREATE UNIQUE INDEX guest_massage_devices_space_mode_uq ON guest_massage_devices (space_id, mode) WHERE status = 'bound';
CREATE INDEX guest_massage_devices_store_id_fk_idx ON guest_massage_devices (store_id, status, id DESC);
CREATE INDEX guest_massage_devices_space_id_fk_idx ON guest_massage_devices (space_id) WHERE space_id IS NOT NULL;
CREATE INDEX guest_massage_devices_bound_by_fk_idx ON guest_massage_devices (bound_by) WHERE bound_by IS NOT NULL;
CREATE INDEX guest_massage_devices_ended_by_fk_idx ON guest_massage_devices (ended_by) WHERE ended_by IS NOT NULL;

COMMENT ON TABLE guest_massage_devices IS '对客按摩 APK（包房按摩 / 休息按摩）的设备（店主 2026-12-23）：每只 APK 一行，凭设备钥匙认出绑在哪个位置；解绑只改状态，历史留着。没有金额列';
COMMENT ON COLUMN guest_massage_devices.mode IS '哪只 APK：room 包房按摩 / lounge 休息按摩（领号时页面报的）';
COMMENT ON COLUMN guest_massage_devices.key_hash IS '设备钥匙的 sha256（十六进制）；钥匙只在那只 APK 的 Cookie 里';
COMMENT ON COLUMN guest_massage_devices.status IS 'pending 待绑（电视上显示终端号）/ bound 已绑 / ended 已解绑或已重新领号';
COMMENT ON COLUMN guest_massage_devices.pair_code IS '终端号：电视上显示、管理员在后台输入的 6 位号（待绑时才有，过期后电视自动换新号）；不是凭证';
COMMENT ON COLUMN guest_massage_devices.space_id IS '绑在哪个位置（房间 / 休息大厅床位）；下单挂在这个位置在用的 room_terminals 那一行上';
COMMENT ON COLUMN guest_massage_devices.bind_key IS '后台绑定的操作编号：回复没收到时原样重提认出是同一次';
COMMENT ON COLUMN guest_massage_devices.first_ip IS '领号时的来源地址（门店出口，给后台核对用，不当身份）';
COMMENT ON COLUMN guest_massage_devices.last_ip IS '最近一次来取数据的来源地址（每分钟最多记一次）';
COMMENT ON COLUMN guest_massage_devices.end_reason IS '为什么不用了：后台解绑、位置解绑、换了一台、重新领号';
