-- 康美养生排队等房二级页面与 VIP 优先服务（店主 2026-12-19 确认《康美养生 VIP 优先服务方案 V1.0》与康美养生排队等房二级页面，设计见 docs/ROOM_WAITS.md）：
--   ① room_waits 新增可空的 target_category_id（排队指定的目标房型）、vip（是否加入 VIP 优先服务队列）、
--      priority_protected_at / priority_protected_by（普通客人等满 20 分钟后由员工手动加入优先保护的时刻与经办人，保留原 created_at）；
--   ② room_registrations 新增可空的 priority_protected_at / priority_protected_by（安排项目开房候排的普通客人等满 20 分钟手动加入优先保护，保留原 opened_at）；
--   ③ 新建按门店隔离的 vip_queue_state 表，记录「安排项目候排（room_await）」与「排队等房（room_wait）」两套 2:1 实际插队名额已用数（0–2）。
-- 外键指向 staff（schema-health 的例外，不另建索引）；新约束先 NOT VALID，VALIDATE 与 target_category_id 外键索引并发创建在 1028_room_wait_vip_priority_validate.sql。
-- 风险已知：只加可空或带默认值的列及一张空表，现有行满足新约束，不改已有数据；旧版本代码不读新增列与新表，回滚前后行为一致。
-- 回滚：先 docs/rollback/1028_room_wait_vip_priority_validate.down.sql，再 docs/rollback/1027_room_wait_vip_priority.down.sql。

-- ───────────── ① room_waits 扩展 ─────────────
ALTER TABLE room_waits ADD COLUMN IF NOT EXISTS target_category_id bigint;
ALTER TABLE room_waits ADD COLUMN IF NOT EXISTS vip boolean NOT NULL DEFAULT false;
ALTER TABLE room_waits ADD COLUMN IF NOT EXISTS priority_protected_at timestamptz;
ALTER TABLE room_waits ADD COLUMN IF NOT EXISTS priority_protected_by bigint;

ALTER TABLE room_waits ADD CONSTRAINT room_waits_target_category_id_fkey FOREIGN KEY (target_category_id) REFERENCES room_categories (id) NOT VALID;
ALTER TABLE room_waits ADD CONSTRAINT room_waits_priority_protected_by_fkey FOREIGN KEY (priority_protected_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_waits ADD CONSTRAINT room_waits_priority_protected_check
  CHECK ((priority_protected_at IS NULL) = (priority_protected_by IS NULL)) NOT VALID;

COMMENT ON COLUMN room_waits.target_category_id IS '排队等房指定的目标房型（room_categories.id）；空 = 兼容升级前按项目可用房间自动匹配；指定房型时若该房型未满拦截排队，留房优先匹配该房型';
COMMENT ON COLUMN room_waits.vip IS '排队等房时是否加入 VIP 优先服务队列（与手动优先保护客人同等优先，遵循 2:1 实际插队规则）';
COMMENT ON COLUMN room_waits.priority_protected_at IS '普通客人等满 20 分钟后由员工手动加入「优先保护」的时刻；不修改原 created_at，保留原登记时间参与优先队列排序';
COMMENT ON COLUMN room_waits.priority_protected_by IS '手动将该条排队等房纳入「优先保护」的经办员工';

-- ───────────── ② room_registrations 扩展 ─────────────
ALTER TABLE room_registrations ADD COLUMN IF NOT EXISTS priority_protected_at timestamptz;
ALTER TABLE room_registrations ADD COLUMN IF NOT EXISTS priority_protected_by bigint;

ALTER TABLE room_registrations ADD CONSTRAINT room_registrations_priority_protected_by_fkey FOREIGN KEY (priority_protected_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_registrations ADD CONSTRAINT room_registrations_priority_protected_check
  CHECK ((priority_protected_at IS NULL) = (priority_protected_by IS NULL)) NOT VALID;

COMMENT ON COLUMN room_registrations.priority_protected_at IS '开房候排普通客人等满 20 分钟后由员工手动加入「优先保护」的时刻；不修改原 opened_at，仅本次项目安排生效，不改变会员身份';
COMMENT ON COLUMN room_registrations.priority_protected_by IS '手动将该条候排登记纳入「优先保护」的经办员工';

-- ───────────── ③ VIP 2:1 实际插队名额状态表 ─────────────
CREATE TABLE IF NOT EXISTS vip_queue_state (
  store_id bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  scope text NOT NULL CHECK (scope IN ('room_await', 'room_wait')),
  bucket_key text NOT NULL CHECK (bucket_key = btrim(bucket_key) AND char_length(bucket_key) BETWEEN 1 AND 40),
  cut_in_count integer NOT NULL DEFAULT 0 CHECK (cut_in_count BETWEEN 0 AND 2),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, scope, bucket_key)
);

COMMENT ON TABLE vip_queue_state IS '康美养生 VIP 优先服务 2:1 实际插队名额状态（店主 2026-12-19 V1.0）：按门店与业务桶记录当前连续实际插队数（0–2），仅在优先客人排到更早登记普通客人前面时递增，安排普通客人或单队等候时清零';
COMMENT ON COLUMN vip_queue_state.store_id IS '门店编号（按门店隔离）';
COMMENT ON COLUMN vip_queue_state.scope IS '适用场景：room_await（安排项目开房候排等技师）/ room_wait（康美养生排队等房）';
COMMENT ON COLUMN vip_queue_state.bucket_key IS '队列分桶键：候排为 default，排队等房按目标房型 cat:<categoryId> 或 any';
COMMENT ON COLUMN vip_queue_state.cut_in_count IS '当前已连续占用的实际插队名额数（0、1、2；达到 2 时下一位须安排先登记的普通客人）';
COMMENT ON COLUMN vip_queue_state.updated_at IS '最近一次更新名额计数的时刻';
