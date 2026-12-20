-- 对客按摩双 APK（包房按摩 / 休息按摩，店主 2026-12-19，方式 C）：
--   1) massage_unlock_cards：员工固定权限卡绑定（按门店隔离，与 CQ4 已关闭的收银台快捷授权解耦），刷卡仅用于解锁对客按摩下单；
--   2) guest_massage_unlocks：员工刷固定权限卡后签发的一次性短时解锁凭证（库里只存 SHA-256 摘要，消费一次即失效）；
--   3) guest_massage_orders：对客按摩 APK 下单记录——休息按摩（mode=lounge）直连挂账派钟（fulfillment=dispatched），
--      包房按摩（mode=room）0.5 秒实时推送至康美「项目安排」待排房出单（fulfillment=arrange_queue）。
-- 所有外键与 CHECK 先 NOT VALID（1030 不开事务 VALIDATE），不改已有表与数据。
-- 回滚：先 docs/rollback/1030_guest_massage_apk_validate.down.sql，再 docs/rollback/1029_guest_massage_apk.down.sql。

CREATE TABLE massage_unlock_cards (
  id          bigserial PRIMARY KEY,
  store_id    bigint NOT NULL DEFAULT yuzu_store(),
  staff_id    bigint NOT NULL,
  card_uid    text NOT NULL,
  label       text NOT NULL DEFAULT '',
  active      boolean NOT NULL DEFAULT true,
  created_by  bigint NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_by  bigint,
  revoked_at  timestamptz
);

ALTER TABLE massage_unlock_cards ADD CONSTRAINT massage_unlock_cards_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE massage_unlock_cards ADD CONSTRAINT massage_unlock_cards_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES staff (id) NOT VALID;
ALTER TABLE massage_unlock_cards ADD CONSTRAINT massage_unlock_cards_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE massage_unlock_cards ADD CONSTRAINT massage_unlock_cards_revoked_by_fkey FOREIGN KEY (revoked_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE massage_unlock_cards ADD CONSTRAINT massage_unlock_cards_uid_chk CHECK (card_uid ~ '^[0-9A-Z]{4,32}$') NOT VALID;
ALTER TABLE massage_unlock_cards ADD CONSTRAINT massage_unlock_cards_label_chk CHECK (char_length(label) <= 40) NOT VALID;
ALTER TABLE massage_unlock_cards ADD CONSTRAINT massage_unlock_cards_revoke_chk
  CHECK ((NOT active) = (revoked_at IS NOT NULL) AND (revoked_at IS NULL) = (revoked_by IS NULL)) NOT VALID;

CREATE UNIQUE INDEX massage_unlock_cards_store_uid_uq ON massage_unlock_cards (store_id, card_uid) WHERE active;
CREATE INDEX massage_unlock_cards_store_id_fk_idx ON massage_unlock_cards (store_id);
CREATE INDEX massage_unlock_cards_staff_id_fk_idx ON massage_unlock_cards (staff_id);
CREATE INDEX massage_unlock_cards_created_by_fk_idx ON massage_unlock_cards (created_by);
CREATE INDEX massage_unlock_cards_revoked_by_fk_idx ON massage_unlock_cards (revoked_by) WHERE revoked_by IS NOT NULL;

COMMENT ON TABLE massage_unlock_cards IS '对客按摩下单的员工固定权限卡（2026-12-19）：按门店绑定固定 IC 卡芯片号，仅用于包房按摩 / 休息按摩 APK 下单前员工二次确认解锁，与 CQ4 收银台快捷授权独立；与手牌、技师工牌、权限卡芯片互斥';
COMMENT ON COLUMN massage_unlock_cards.card_uid IS '权限卡芯片号（大写字母与数字 4–32 位），同一门店在用卡片唯一';
COMMENT ON COLUMN massage_unlock_cards.label IS '卡片备注名称（如「康美解锁卡1号」，最多 40 字）';

CREATE TABLE guest_massage_unlocks (
  id          bigserial PRIMARY KEY,
  store_id    bigint NOT NULL DEFAULT yuzu_store(),
  terminal_id bigint NOT NULL,
  card_id     bigint NOT NULL,
  staff_id    bigint NOT NULL,
  token_hash  text NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE guest_massage_unlocks ADD CONSTRAINT guest_massage_unlocks_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE guest_massage_unlocks ADD CONSTRAINT guest_massage_unlocks_terminal_id_fkey FOREIGN KEY (terminal_id) REFERENCES room_terminals (id) NOT VALID;
ALTER TABLE guest_massage_unlocks ADD CONSTRAINT guest_massage_unlocks_card_id_fkey FOREIGN KEY (card_id) REFERENCES massage_unlock_cards (id) NOT VALID;
ALTER TABLE guest_massage_unlocks ADD CONSTRAINT guest_massage_unlocks_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES staff (id) NOT VALID;
ALTER TABLE guest_massage_unlocks ADD CONSTRAINT guest_massage_unlocks_hash_chk CHECK (token_hash ~ '^[0-9a-f]{64}$') NOT VALID;

CREATE UNIQUE INDEX guest_massage_unlocks_hash_uq ON guest_massage_unlocks (token_hash);
CREATE INDEX guest_massage_unlocks_store_id_fk_idx ON guest_massage_unlocks (store_id);
CREATE INDEX guest_massage_unlocks_terminal_id_fk_idx ON guest_massage_unlocks (terminal_id, id DESC);
CREATE INDEX guest_massage_unlocks_card_id_fk_idx ON guest_massage_unlocks (card_id);
CREATE INDEX guest_massage_unlocks_staff_id_fk_idx ON guest_massage_unlocks (staff_id);

COMMENT ON TABLE guest_massage_unlocks IS '对客按摩下单的一次性短时解锁凭证（2026-12-19）：员工刷固定权限卡后生成，库里只存 SHA-256 摘要，消费一次或过期即作废';
COMMENT ON COLUMN guest_massage_unlocks.token_hash IS '一次性解锁令牌的 SHA-256 十六进制摘要（64 位）';

CREATE TABLE guest_massage_orders (
  id                bigserial PRIMARY KEY,
  store_id          bigint NOT NULL DEFAULT yuzu_store(),
  mode              text NOT NULL,
  fulfillment       text NOT NULL,
  status            text NOT NULL DEFAULT 'pending',
  terminal_id       bigint NOT NULL,
  source_space_id   bigint NOT NULL,
  visit_id          bigint NOT NULL,
  tag_id            bigint NOT NULL,
  technician_id     bigint NOT NULL,
  item_id           bigint NOT NULL,
  item_category     text NOT NULL DEFAULT '',
  duration_minutes  integer,
  amount_cents      integer NOT NULL,
  unlocked_by       bigint NOT NULL,
  unlock_card_id    bigint NOT NULL,
  session_id        bigint,
  seat_order_id     bigint,
  arranged_space_id bigint,
  arranged_by       bigint,
  arranged_at       timestamptz,
  acked_by          bigint,
  acked_at          timestamptz,
  cancel_reason     text NOT NULL DEFAULT '',
  cancelled_by      bigint,
  cancelled_at      timestamptz,
  client_key        uuid NOT NULL,
  created_by        bigint NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_terminal_id_fkey FOREIGN KEY (terminal_id) REFERENCES room_terminals (id) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_source_space_id_fkey FOREIGN KEY (source_space_id) REFERENCES spaces (id) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_visit_id_fkey FOREIGN KEY (visit_id) REFERENCES visits (id) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_tag_id_fkey FOREIGN KEY (tag_id) REFERENCES hand_tags (id) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_technician_id_fkey FOREIGN KEY (technician_id) REFERENCES technicians (id) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_item_id_fkey FOREIGN KEY (item_id) REFERENCES service_items (id) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_unlocked_by_fkey FOREIGN KEY (unlocked_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_unlock_card_id_fkey FOREIGN KEY (unlock_card_id) REFERENCES massage_unlock_cards (id) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_session_id_fkey FOREIGN KEY (session_id) REFERENCES technician_sessions (id) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_seat_order_id_fkey FOREIGN KEY (seat_order_id) REFERENCES seat_orders (id) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_arranged_space_id_fkey FOREIGN KEY (arranged_space_id) REFERENCES spaces (id) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_arranged_by_fkey FOREIGN KEY (arranged_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_acked_by_fkey FOREIGN KEY (acked_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_cancelled_by_fkey FOREIGN KEY (cancelled_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;

ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_mode_chk CHECK (mode IN ('room', 'lounge')) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_fulfillment_chk CHECK (fulfillment IN ('arrange_queue', 'dispatched')) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_status_chk CHECK (status IN ('pending', 'dispatched', 'arranged', 'cancelled')) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_amount_chk CHECK (amount_cents > 0) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_duration_chk CHECK (duration_minutes IS NULL OR duration_minutes > 0) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_arranged_chk
  CHECK ((status = 'arranged') = (arranged_at IS NOT NULL) AND (arranged_at IS NULL) = (arranged_by IS NULL)) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_acked_chk
  CHECK ((acked_at IS NULL) = (acked_by IS NULL)) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_cancel_chk
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL) AND (cancelled_at IS NULL) = (cancelled_by IS NULL)) NOT VALID;
ALTER TABLE guest_massage_orders ADD CONSTRAINT guest_massage_orders_cancel_reason_chk
  CHECK (CASE WHEN status = 'cancelled' THEN char_length(btrim(cancel_reason)) BETWEEN 2 AND 60 ELSE cancel_reason = '' END) NOT VALID;

CREATE UNIQUE INDEX guest_massage_orders_client_key_uq ON guest_massage_orders (client_key);
CREATE INDEX guest_massage_orders_store_recent_idx ON guest_massage_orders (store_id, created_at DESC);
CREATE INDEX guest_massage_orders_store_id_fk_idx ON guest_massage_orders (store_id);
CREATE INDEX guest_massage_orders_terminal_id_fk_idx ON guest_massage_orders (terminal_id, id DESC);
CREATE INDEX guest_massage_orders_source_space_id_fk_idx ON guest_massage_orders (source_space_id);
CREATE INDEX guest_massage_orders_visit_id_fk_idx ON guest_massage_orders (visit_id, id DESC);
CREATE INDEX guest_massage_orders_tag_id_fk_idx ON guest_massage_orders (tag_id);
CREATE INDEX guest_massage_orders_technician_id_fk_idx ON guest_massage_orders (technician_id);
CREATE INDEX guest_massage_orders_item_id_fk_idx ON guest_massage_orders (item_id);
CREATE INDEX guest_massage_orders_unlocked_by_fk_idx ON guest_massage_orders (unlocked_by);
CREATE INDEX guest_massage_orders_unlock_card_id_fk_idx ON guest_massage_orders (unlock_card_id);
CREATE INDEX guest_massage_orders_session_id_fk_idx ON guest_massage_orders (session_id) WHERE session_id IS NOT NULL;
CREATE INDEX guest_massage_orders_seat_order_id_fk_idx ON guest_massage_orders (seat_order_id) WHERE seat_order_id IS NOT NULL;
CREATE INDEX guest_massage_orders_arranged_space_id_fk_idx ON guest_massage_orders (arranged_space_id) WHERE arranged_space_id IS NOT NULL;
CREATE INDEX guest_massage_orders_arranged_by_fk_idx ON guest_massage_orders (arranged_by) WHERE arranged_by IS NOT NULL;
CREATE INDEX guest_massage_orders_acked_by_fk_idx ON guest_massage_orders (acked_by) WHERE acked_by IS NOT NULL;
CREATE INDEX guest_massage_orders_cancelled_by_fk_idx ON guest_massage_orders (cancelled_by) WHERE cancelled_by IS NOT NULL;
CREATE INDEX guest_massage_orders_created_by_fk_idx ON guest_massage_orders (created_by);

COMMENT ON TABLE guest_massage_orders IS '对客按摩双 APK（包房按摩 / 休息按摩）下单记录（2026-12-19，方式 C）：员工刷固定权限卡解锁后由客人刷手牌下单；休息按摩直连挂账派钟，包房按摩 0.5 秒实时推送至康美「项目安排」一键带入排房出单';
COMMENT ON COLUMN guest_massage_orders.mode IS 'APK 模式：room（包房按摩）/ lounge（休息按摩）';
COMMENT ON COLUMN guest_massage_orders.fulfillment IS '履约方式：arrange_queue（推康美项目安排排房出单）/ dispatched（直连挂账派钟）';
COMMENT ON COLUMN guest_massage_orders.status IS '状态：pending（待康美排房）/ dispatched（已直连派钟）/ arranged（康美已排房出单）/ cancelled（已取消）';
COMMENT ON COLUMN guest_massage_orders.amount_cents IS '下单时核对的参考标价（分，按技师等级取专业价 / 资深价）';
COMMENT ON COLUMN guest_massage_orders.unlocked_by IS '刷固定权限卡二次确认解锁的员工编号';
COMMENT ON COLUMN guest_massage_orders.client_key IS '操作编号（幂等键）：原样重提返回同一单，休息按摩同时作为挂账明细 post_key';
