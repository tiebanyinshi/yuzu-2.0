-- 泰格锁具 V4.0 衣柜同步、前台开牌解锁/离场关锁自动联动与柜况权限收敛（店主 2026-12-27，docs/LOCKERS_V8149.md 第 9 节）：
--   ① 新增「柜况管理与衣柜远程开柜 / 泰格同步」权限（frontdesk.lockers）：默认仅授前厅部（负责人与员工）、总经办，以及固定全权限的总裁与技术支持部；
--      先记 position_config_log 再写入 position_suggestions（照 1119 的写法，幂等、可精确回滚，不动超级管理员已改过的岗位覆盖与个人微调）；
--   ② 新建衣柜同步状态表 locker_sync_states（每张衣柜手牌最多一行）：记录目标锁柜模式（进场解锁 / 空闲关锁）、单柜收敛版本号、下发状态与重试退避，
--      以及泰格 V4.0 主动推送或对账查询回报的远端锁具状态与芯片号；外键与 CHECK 约束先 NOT VALID，1168 再 VALIDATE。
-- 风险已知：只追加前厅部与总经办的默认建议权限并新建一张空表，不改任何已有账本、手牌、来访或员工数据。
-- 回滚：先 docs/rollback/1168_taige_locker_sync_validate.down.sql，再 docs/rollback/1167_taige_locker_sync.down.sql。

INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', c.key,
  jsonb_build_object(
    'added', '["frontdesk.lockers"]'::jsonb,
    'removed', '[]'::jsonb,
    'note', '柜况与衣柜远程开柜权限默认仅授前厅部、总经办、技术支持部与总裁（店主 2026-12-27，迁移 1167）'
  )
FROM position_catalog c
WHERE c.key IN ('front.lead', 'front.staff', 'gmo')
  AND NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key AND s.permission = 'frontdesk.lockers')
ORDER BY c.key COLLATE "C";

INSERT INTO position_suggestions (position_key, permission)
SELECT l.position_key, 'frontdesk.lockers'
FROM position_config_log l
WHERE l.action = 'suggestions'
  AND l.detail->>'note' = '柜况与衣柜远程开柜权限默认仅授前厅部、总经办、技术支持部与总裁（店主 2026-12-27，迁移 1167）'
ON CONFLICT DO NOTHING;

CREATE TABLE locker_sync_states (
  tag_id             bigint PRIMARY KEY,
  store_id           bigint NOT NULL,
  tag_code           text NOT NULL,
  desired_mode       text,
  desired_seq        bigint NOT NULL DEFAULT 0,
  desired_source     text,
  desired_reason     text,
  desired_at         timestamptz,
  applied_mode       text,
  sync_status        text NOT NULL DEFAULT 'idle',
  last_attempt_at    timestamptz,
  synced_at          timestamptz,
  last_error         text,
  retry_count        integer NOT NULL DEFAULT 0,
  next_retry_at      timestamptz,
  remote_mode        text,
  remote_run_status  text,
  remote_sell_status text,
  remote_hand_status text,
  remote_card_uid    text,
  remote_reported_at timestamptz,
  updated_at         timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_tag_id_fkey FOREIGN KEY (tag_id) REFERENCES hand_tags (id) NOT VALID;
ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_desired_mode_check CHECK (desired_mode IS NULL OR desired_mode IN ('in', 'free')) NOT VALID;
ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_applied_mode_check CHECK (applied_mode IS NULL OR applied_mode IN ('in', 'free')) NOT VALID;
ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_desired_seq_check CHECK (desired_seq >= 0) NOT VALID;
ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_retry_count_check CHECK (retry_count >= 0) NOT VALID;
ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_sync_status_check CHECK (sync_status IN ('idle', 'pending', 'synced', 'failed', 'uncertain')) NOT VALID;
ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_remote_mode_check CHECK (remote_mode IS NULL OR remote_mode IN ('free', 'in', 'consumption', 'out')) NOT VALID;
ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_remote_run_status_check CHECK (remote_run_status IS NULL OR remote_run_status IN ('ok', 'comm_fault', 'lock_fault')) NOT VALID;
ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_remote_sell_status_check CHECK (remote_sell_status IS NULL OR remote_sell_status IN ('unsold', 'sold', 'forbidden')) NOT VALID;
ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_remote_hand_status_check CHECK (remote_hand_status IS NULL OR remote_hand_status IN ('absent', 'present')) NOT VALID;

CREATE INDEX locker_sync_states_store_status_idx ON locker_sync_states (store_id, sync_status, next_retry_at);

COMMENT ON TABLE locker_sync_states IS '衣柜锁与泰格 V4.0 后台的双向同步与对账状态（店主 2026-12-27，docs/LOCKERS_V8149.md 第 9 节）：每张衣柜手牌最多一行，单柜按 desired_seq 串行收敛，防开牌/离场异步乱序并支持定时对账重试；没有金额列';
COMMENT ON COLUMN locker_sync_states.tag_id IS '关联手牌编号（hand_tags.id），一牌一柜主键';
COMMENT ON COLUMN locker_sync_states.store_id IS '门店编号（显式写入，不设默认值，防多门店跨店同步）';
COMMENT ON COLUMN locker_sync_states.tag_code IS '手牌/衣柜号快照（如 A8060、9058）';
COMMENT ON COLUMN locker_sync_states.desired_mode IS '柚子期望下发给泰格的衣柜模式：in 进场解锁（手牌可开柜）、free 空闲关锁（手牌不可开柜）';
COMMENT ON COLUMN locker_sync_states.desired_seq IS '单柜目标状态递增版本号：用于防异步乱序覆盖，仅当回写时版本仍一致才标 synced';
COMMENT ON COLUMN locker_sync_states.desired_source IS '最近一次触发同步的业务来源（checkin / swap_in / swap_out / checkout / team_leave / pay_by_leave / cancel / manual）';
COMMENT ON COLUMN locker_sync_states.desired_reason IS '最近一次同步说明或人工操作原因';
COMMENT ON COLUMN locker_sync_states.desired_at IS '最近一次产生目标模式的时刻';
COMMENT ON COLUMN locker_sync_states.applied_mode IS '最近一次确认泰格已生效的衣柜模式（in / free）';
COMMENT ON COLUMN locker_sync_states.sync_status IS '下发同步状态：idle 未下发 / pending 待下发 / synced 已同步 / failed 下发失败 / uncertain 结果待确认';
COMMENT ON COLUMN locker_sync_states.last_attempt_at IS '最近一次尝试调用柜锁桥的时刻';
COMMENT ON COLUMN locker_sync_states.synced_at IS '最近一次确认同步成功的时刻';
COMMENT ON COLUMN locker_sync_states.last_error IS '最近一次失败或待确认的错误说明';
COMMENT ON COLUMN locker_sync_states.retry_count IS '当前目标版本连续重试次数（用于指数退避）';
COMMENT ON COLUMN locker_sync_states.next_retry_at IS '下次后台补偿重试的最早时刻';
COMMENT ON COLUMN locker_sync_states.remote_mode IS '泰格后台最近回报的锁具运行模式：free 空闲 / in 进场 / consumption 消费 / out 离场';
COMMENT ON COLUMN locker_sync_states.remote_run_status IS '泰格后台最近回报的硬件运行状态：ok 正常 / comm_fault 通讯故障 / lock_fault 锁具异常';
COMMENT ON COLUMN locker_sync_states.remote_sell_status IS '泰格后台最近回报的柜售卖状态：unsold 未售卖 / sold 已售卖 / forbidden 禁用';
COMMENT ON COLUMN locker_sync_states.remote_hand_status IS '泰格后台最近回报的手牌状态：absent 无手牌 / present 有手牌';
COMMENT ON COLUMN locker_sync_states.remote_card_uid IS '泰格后台最近回报的该柜绑定手牌芯片号（转大写，用于与 hand_tags.card_uid 对账）';
COMMENT ON COLUMN locker_sync_states.remote_reported_at IS '最近一次收到泰格主动推送或主动拉取状态的时刻';
COMMENT ON COLUMN locker_sync_states.updated_at IS '本行最近更新时间';
