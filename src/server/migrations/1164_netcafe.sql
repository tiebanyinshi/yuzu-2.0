-- 网吧 N1、N2 机位、游戏库、启动记录（docs/NETCAFE.md 第 3、4、11 节，#384 已登记 1164、1165）。
-- 风险已知：只建四张空表，不修改已有台位、使用单、计费与账单。外键与 CHECK 在 1165 校验。
-- 回滚：先 docs/rollback/1165_netcafe_validate.down.sql，再 docs/rollback/1164_netcafe.down.sql。已有资料拒绝自动回滚。

CREATE TABLE netcafe_machines (
  id               bigserial PRIMARY KEY,
  store_id         bigint NOT NULL DEFAULT yuzu_store(),
  mac              text NOT NULL,
  hostname         text NOT NULL,
  space_id         bigint,
  bound_by         bigint,
  bound_at         timestamptz,
  shell_version    text NOT NULL DEFAULT '',
  last_ip          text NOT NULL DEFAULT '',
  last_seen_at     timestamptz,
  last_state       text NOT NULL DEFAULT 'locked',
  device_key_hash  text,
  boot_key_hash    text,
  installed_games  bigint[],
  binding_version  integer NOT NULL DEFAULT 1,
  conflict_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX netcafe_machines_key_uq ON netcafe_machines (store_id, device_key_hash);
CREATE UNIQUE INDEX netcafe_machines_mac_uq ON netcafe_machines (store_id, mac);
CREATE UNIQUE INDEX netcafe_machines_space_uq ON netcafe_machines (space_id);
CREATE UNIQUE INDEX netcafe_machines_store_machine_uq ON netcafe_machines (store_id, id);
CREATE INDEX netcafe_machines_bound_by_idx ON netcafe_machines (bound_by);
ALTER TABLE netcafe_machines ADD CONSTRAINT netcafe_machines_store_fk FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE netcafe_machines ADD CONSTRAINT netcafe_machines_space_fk FOREIGN KEY (space_id) REFERENCES spaces (id) NOT VALID;
ALTER TABLE netcafe_machines ADD CONSTRAINT netcafe_machines_staff_fk FOREIGN KEY (bound_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE netcafe_machines ADD CONSTRAINT netcafe_machines_identity_check
  CHECK (mac ~ '^[0-9A-F][02468ACE][0-9A-F]{10}$' AND mac <> '000000000000'
    AND hostname ~ '^[A-Z0-9]([A-Z0-9-]{0,61}[A-Z0-9])?$') NOT VALID;
ALTER TABLE netcafe_machines ADD CONSTRAINT netcafe_machines_binding_check
  CHECK (num_nonnulls(space_id, bound_by, bound_at) IN (0, 3)
    AND binding_version > 0 AND (device_key_hash IS NULL OR device_key_hash ~ '^[0-9a-f]{64}$')
    AND (installed_games IS NULL OR cardinality(installed_games) <= 2000)) NOT VALID;
ALTER TABLE netcafe_machines ADD CONSTRAINT netcafe_machines_report_check
  CHECK (char_length(shell_version) <= 64 AND char_length(last_ip) <= 64
    AND last_state IN ('locked', 'active', 'restarting') AND (boot_key_hash IS NULL OR boot_key_hash ~ '^[0-9a-f]{64}$')) NOT VALID;

-- 老台位表的主键是全局编号。绑定或换店时另核对门店，避免给别店的台位落一条绑定。
CREATE FUNCTION yuzu_netcafe_binding_store() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.space_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM spaces WHERE id = NEW.space_id AND store_id = NEW.store_id) THEN
    RAISE EXCEPTION '机位只能绑定本店台位' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER netcafe_machines_binding_store BEFORE INSERT OR UPDATE OF space_id, store_id ON netcafe_machines
  FOR EACH ROW EXECUTE FUNCTION yuzu_netcafe_binding_store();

COMMENT ON TABLE netcafe_machines IS '网吧电脑。同店一个网卡地址一行，每个台位至多绑定一台电脑。无金额列';
COMMENT ON COLUMN netcafe_machines.mac IS '主网卡地址，十二位大写十六进制，无分隔符。仅用于识别设备，不授予权限';
COMMENT ON COLUMN netcafe_machines.hostname IS '无盘分配的机器名，统一大写。与台号同名也须管理员确认绑定';
COMMENT ON COLUMN netcafe_machines.space_id IS '绑定的本店台位，解绑后为空。使用单仍以原台位为准';
COMMENT ON COLUMN netcafe_machines.device_key_hash IS '每台电脑各不相同的凭据摘要，单凭场地钥匙和网卡地址不能接管已登记的电脑';
COMMENT ON COLUMN netcafe_machines.installed_games IS '外壳最近核实过的本店游戏编号，空数组表示一个都没装，NULL 表示尚未上报';
COMMENT ON COLUMN netcafe_machines.binding_version IS '只在绑定或解绑时递增，报到不改变版本';
COMMENT ON COLUMN netcafe_machines.boot_key_hash IS '本次启动的随机凭据摘要。只用来识别同时报到的不同外壳，不保存原文';
COMMENT ON COLUMN netcafe_machines.last_state IS '外壳最后上报的状态，只用于看板提醒，不能决定是否开台或计费';
COMMENT ON COLUMN netcafe_machines.conflict_at IS '最近一次检测到报到冲突的门店服务端时刻';

CREATE TABLE netcafe_games (
  id                bigserial PRIMARY KEY,
  store_id          bigint NOT NULL DEFAULT yuzu_store(),
  name              text NOT NULL,
  category          text NOT NULL,
  cover             text NOT NULL DEFAULT '',
  executable        text NOT NULL,
  launch_args       text[] NOT NULL DEFAULT '{}',
  sort_order        integer NOT NULL DEFAULT 0,
  recommended       boolean NOT NULL DEFAULT false,
  version           integer NOT NULL DEFAULT 1,
  active            boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX netcafe_games_store_game_uq ON netcafe_games (store_id, id);
CREATE INDEX netcafe_games_menu_idx ON netcafe_games (store_id, active, sort_order, id);
ALTER TABLE netcafe_games ADD CONSTRAINT netcafe_games_store_fk FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE netcafe_games ADD CONSTRAINT netcafe_games_content_check
  CHECK (char_length(btrim(name)) BETWEEN 1 AND 100 AND char_length(btrim(category)) BETWEEN 1 AND 40
    AND version > 0 AND char_length(cover) <= 131072 AND char_length(btrim(executable)) BETWEEN 1 AND 512
    AND cardinality(launch_args) <= 32 AND coalesce(array_ndims(launch_args), 1) = 1
    AND array_position(launch_args, NULL) IS NULL AND char_length(array_to_string(launch_args, ' ')) <= 2048) NOT VALID;

COMMENT ON TABLE netcafe_games IS '门店维护的网吧游戏库。新增默认停用，停用后保留历史启动统计。无金额列';
COMMENT ON COLUMN netcafe_games.cover IS '压缩后的封面缩略图，只接受经校验的 JPEG、PNG 或 WebP';
COMMENT ON COLUMN netcafe_games.executable IS '游戏盘上登记的程序。外壳还须核实允许的目录和程序，客机页面只能按游戏编号申请启动';
COMMENT ON COLUMN netcafe_games.launch_args IS '登记的参数按项存放，不拼接成命令执行';

CREATE TABLE netcafe_game_launches (
  id              bigserial PRIMARY KEY,
  store_id        bigint NOT NULL DEFAULT yuzu_store(),
  machine_id      bigint NOT NULL,
  game_id         bigint NOT NULL,
  launch_key      uuid NOT NULL,
  launched_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX netcafe_game_launches_key_uq ON netcafe_game_launches (store_id, launch_key);
CREATE INDEX netcafe_game_launches_machine_idx ON netcafe_game_launches (store_id, machine_id, launched_at);
CREATE INDEX netcafe_game_launches_game_idx ON netcafe_game_launches (store_id, game_id, launched_at);
CREATE INDEX netcafe_game_launches_time_idx ON netcafe_game_launches (store_id, launched_at);
ALTER TABLE netcafe_game_launches ADD CONSTRAINT netcafe_game_launches_store_fk FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE netcafe_game_launches ADD CONSTRAINT netcafe_game_launches_machine_fk FOREIGN KEY (store_id, machine_id) REFERENCES netcafe_machines (store_id, id) NOT VALID;
ALTER TABLE netcafe_game_launches ADD CONSTRAINT netcafe_game_launches_game_fk FOREIGN KEY (store_id, game_id) REFERENCES netcafe_games (store_id, id) NOT VALID;
CREATE TRIGGER netcafe_game_launches_append_only BEFORE UPDATE OR DELETE ON netcafe_game_launches
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();

COMMENT ON TABLE netcafe_game_launches IS '网吧游戏启动记录，只追加。仅记本店电脑、游戏、每次启动的操作编号和时刻，不关联客人或手牌。无金额列';
COMMENT ON COLUMN netcafe_game_launches.launch_key IS '同一次启动重报仍用原编号，同店只计一次';

-- 管理员重试可能晚于下一次编辑，单独保留回执，不能用当前版本判断上一次有没有办成。
CREATE TABLE netcafe_admin_ops (
  store_id      bigint NOT NULL DEFAULT yuzu_store(),
  client_key    uuid NOT NULL,
  request_hash  text NOT NULL,
  machine_id    bigint,
  game_id       bigint,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, client_key)
);
CREATE INDEX netcafe_admin_ops_machine_idx ON netcafe_admin_ops (store_id, machine_id);
CREATE INDEX netcafe_admin_ops_game_idx ON netcafe_admin_ops (store_id, game_id);
ALTER TABLE netcafe_admin_ops ADD CONSTRAINT netcafe_admin_ops_machine_fk FOREIGN KEY (store_id, machine_id) REFERENCES netcafe_machines (store_id, id) NOT VALID;
ALTER TABLE netcafe_admin_ops ADD CONSTRAINT netcafe_admin_ops_game_fk FOREIGN KEY (store_id, game_id) REFERENCES netcafe_games (store_id, id) NOT VALID;
ALTER TABLE netcafe_admin_ops ADD CONSTRAINT netcafe_admin_ops_store_fk FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE netcafe_admin_ops ADD CONSTRAINT netcafe_admin_ops_request_check
  CHECK (request_hash ~ '^[0-9a-f]{64}$' AND num_nonnulls(machine_id, game_id) = 1) NOT VALID;
CREATE TRIGGER netcafe_admin_ops_append_only BEFORE UPDATE OR DELETE ON netcafe_admin_ops
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE netcafe_admin_ops IS '网吧机位绑定、游戏维护的操作回执。只追加，重试时返回原来编号。无金额列';
COMMENT ON COLUMN netcafe_admin_ops.request_hash IS '操作类型、员工编号和原请求的摘要，不存封面或凭据原文';
COMMENT ON COLUMN netcafe_admin_ops.machine_id IS '绑定操作对应的本店电脑，和游戏编号有且只有一个';
COMMENT ON COLUMN netcafe_admin_ops.game_id IS '游戏维护对应的本店游戏，和电脑编号有且只有一个';
