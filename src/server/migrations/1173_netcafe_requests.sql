-- 网吧扩展联测的申请与操作回执（docs/NETCAFE.md 第 10 节，#384 已登记 1173、1174）。
-- 风险已知：只建三张空表，未修改原使用单、账单或机位绑定。1174 校验外键及状态约束。
-- 回滚：先 docs/rollback/1174_netcafe_requests_validate.down.sql，再 docs/rollback/1173_netcafe_requests.down.sql。

CREATE TABLE netcafe_requests (
  id bigserial PRIMARY KEY,
  store_id bigint NOT NULL DEFAULT yuzu_store(),
  machine_id bigint NOT NULL,
  binding_version integer NOT NULL,
  space_id bigint NOT NULL,
  visit_id bigint NOT NULL,
  usage_id bigint NOT NULL,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'waiting',
  version integer NOT NULL DEFAULT 1,
  details jsonb NOT NULL,
  target_id bigint,
  target_version integer,
  target_space_id bigint,
  locked_at timestamptz,
  staff_id bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX netcafe_requests_store_uq ON netcafe_requests (store_id,id);
CREATE INDEX netcafe_requests_board_idx ON netcafe_requests (store_id,status,id);
CREATE INDEX netcafe_requests_machine_idx ON netcafe_requests (store_id,machine_id,binding_version,id);
CREATE INDEX netcafe_requests_target_idx ON netcafe_requests (store_id,target_id);
CREATE INDEX netcafe_requests_space_idx ON netcafe_requests (space_id);
CREATE INDEX netcafe_requests_dest_idx ON netcafe_requests (target_space_id);
CREATE INDEX netcafe_requests_visit_idx ON netcafe_requests (visit_id);
CREATE INDEX netcafe_requests_usage_idx ON netcafe_requests (usage_id);
CREATE INDEX netcafe_requests_staff_idx ON netcafe_requests (staff_id);
CREATE UNIQUE INDEX netcafe_requests_move_uq ON netcafe_requests (usage_id) WHERE kind='transfer' AND status IN ('accepted','done');
ALTER TABLE netcafe_requests ADD CONSTRAINT nc_req_store_fk FOREIGN KEY (store_id) REFERENCES stores(id) NOT VALID;
ALTER TABLE netcafe_requests ADD CONSTRAINT nc_req_machine_fk FOREIGN KEY (store_id,machine_id) REFERENCES netcafe_machines(store_id,id) NOT VALID;
ALTER TABLE netcafe_requests ADD CONSTRAINT nc_req_target_fk FOREIGN KEY (store_id,target_id) REFERENCES netcafe_machines(store_id,id) NOT VALID;
ALTER TABLE netcafe_requests ADD CONSTRAINT nc_req_space_fk FOREIGN KEY (space_id) REFERENCES spaces(id) NOT VALID;
ALTER TABLE netcafe_requests ADD CONSTRAINT nc_req_dest_fk FOREIGN KEY (target_space_id) REFERENCES spaces(id) NOT VALID;
ALTER TABLE netcafe_requests ADD CONSTRAINT nc_req_visit_fk FOREIGN KEY (visit_id) REFERENCES visits(id) NOT VALID;
ALTER TABLE netcafe_requests ADD CONSTRAINT nc_req_usage_fk FOREIGN KEY (usage_id) REFERENCES space_usages(id) NOT VALID;
ALTER TABLE netcafe_requests ADD CONSTRAINT nc_req_staff_fk FOREIGN KEY (staff_id) REFERENCES staff(id) NOT VALID;
ALTER TABLE netcafe_requests ADD CONSTRAINT nc_req_fields CHECK (
  kind IN ('food','service','transfer') AND status IN ('waiting','accepted','done','cancelled')
  AND version > 0 AND binding_version > 0 AND jsonb_typeof(details)='object'
  AND (status='waiting' OR staff_id IS NOT NULL)
  AND ((kind='transfer' AND target_id IS NOT NULL AND target_id<>machine_id AND target_version>0 AND target_version IS NOT NULL AND target_space_id<>space_id AND target_space_id IS NOT NULL)
    OR (kind<>'transfer' AND num_nonnulls(target_id,target_version,target_space_id,locked_at)=0))
  AND (kind<>'transfer' OR status<>'done' OR locked_at IS NOT NULL)
) NOT VALID;
COMMENT ON TABLE netcafe_requests IS '隔离联测的机位点餐请求、服务与换机申请。状态按版本推进，办理与操作回执同事务';
COMMENT ON COLUMN netcafe_requests.details IS '服务类别或换机价目，点餐仅发出到场请求，不含卡片原始读数和设备凭据';
COMMENT ON COLUMN netcafe_requests.locked_at IS '换机原电脑在收到指定交接编号并锁屏以后的确认时间。没有回执禁止放行目标电脑';
COMMENT ON COLUMN netcafe_requests.usage_id IS '原计费使用单。换机不改开台原始资料';

CREATE TABLE netcafe_request_ops (
  store_id bigint NOT NULL DEFAULT yuzu_store(),
  client_key uuid NOT NULL,
  request_hash text NOT NULL,
  request_id bigint,
  staff_id bigint,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id,client_key)
);
CREATE INDEX netcafe_request_ops_request_idx ON netcafe_request_ops(store_id,request_id);
CREATE INDEX netcafe_request_ops_staff_idx ON netcafe_request_ops(staff_id);
ALTER TABLE netcafe_request_ops ADD CONSTRAINT nc_op_store_fk FOREIGN KEY (store_id) REFERENCES stores(id) NOT VALID;
ALTER TABLE netcafe_request_ops ADD CONSTRAINT nc_op_request_fk FOREIGN KEY (store_id,request_id) REFERENCES netcafe_requests(store_id,id) NOT VALID;
ALTER TABLE netcafe_request_ops ADD CONSTRAINT nc_op_staff_fk FOREIGN KEY (staff_id) REFERENCES staff(id) NOT VALID;
ALTER TABLE netcafe_request_ops ADD CONSTRAINT nc_op_fields CHECK (request_hash ~ '^[0-9a-f]{64}$' AND jsonb_typeof(result)='object' AND num_nonnulls(request_id,staff_id)>0) NOT VALID;
CREATE TRIGGER netcafe_request_ops_append_only BEFORE UPDATE OR DELETE ON netcafe_request_ops FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE netcafe_request_ops IS '网吧申请、员工办理与电源演练回执。按店、编号和内容摘要重放，不向真实电源设备发指令';
COMMENT ON COLUMN netcafe_request_ops.result IS '申请编号与处理状态，或电源演练逐机结果。无金额或凭据';

CREATE TABLE netcafe_power_events (
  id bigserial PRIMARY KEY,
  store_id bigint NOT NULL DEFAULT yuzu_store(),
  machine_id bigint NOT NULL,
  binding_version integer NOT NULL,
  code text NOT NULL,
  direction text NOT NULL,
  usage_id bigint,
  staff_id bigint NOT NULL,
  client_key uuid NOT NULL,
  eligible boolean NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX netcafe_power_events_once ON netcafe_power_events(store_id,client_key,machine_id);
CREATE INDEX netcafe_power_events_machine ON netcafe_power_events(store_id,machine_id);
CREATE INDEX netcafe_power_events_staff ON netcafe_power_events(staff_id);
CREATE INDEX netcafe_power_events_usage ON netcafe_power_events(usage_id);
ALTER TABLE netcafe_power_events ADD CONSTRAINT nc_power_store_fk FOREIGN KEY (store_id) REFERENCES stores(id) NOT VALID;
ALTER TABLE netcafe_power_events ADD CONSTRAINT nc_power_device_fk FOREIGN KEY (store_id,machine_id) REFERENCES netcafe_machines(store_id,id) NOT VALID;
ALTER TABLE netcafe_power_events ADD CONSTRAINT nc_power_staff_fk FOREIGN KEY (staff_id) REFERENCES staff(id) NOT VALID;
ALTER TABLE netcafe_power_events ADD CONSTRAINT nc_power_usage_fk FOREIGN KEY (usage_id) REFERENCES space_usages(id) NOT VALID;
ALTER TABLE netcafe_power_events ADD CONSTRAINT nc_power_fields CHECK (direction IN ('wake','shutdown') AND binding_version>0 AND (eligible=(reason='')) AND (usage_id IS NULL OR direction='wake')) NOT VALID;
CREATE TRIGGER netcafe_power_events_append_only BEFORE UPDATE OR DELETE ON netcafe_power_events FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE netcafe_power_events IS '仅联测。每次开台唤醒或员工确认的电源计划逐机模拟回执，不代表真机执行成功';
COMMENT ON COLUMN netcafe_power_events.eligible IS '当时符合电源联动条件。否时记下跳过原因';
