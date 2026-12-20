-- 水吧功能变更需求（店主 2026-12-17「水吧功能变更需求」与追加确认）：吧台「待取餐」页 F2 叫号，叫号次数存下来。
--   pickup_calls：每叫一次号一行（哪一张取餐号、操作编号、经办人、时间），只追加；叫了几次 = 这张取餐号的行数。
--   同一个编号原样重提返回原来的结果（不多记一次），用在别的取餐号上拒绝（src/server/modules/dining-pickup.ts 的 callPickup）。
-- 新表的外键随建表一起建（空表，照 916 的先例），不另开 VALIDATE。
-- 风险已知：新建一张表，不改已有的行。
-- 回滚：docs/rollback/1018_pickup_calls.down.sql。

CREATE TABLE pickup_calls (
  id                bigserial PRIMARY KEY,
  store_id          bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  pickup_ticket_id  bigint NOT NULL REFERENCES pickup_tickets (id),
  client_key        uuid NOT NULL,
  staff_id          bigint NOT NULL REFERENCES staff (id),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX pickup_calls_client_key_uq ON pickup_calls (client_key);
CREATE INDEX pickup_calls_ticket_idx ON pickup_calls (pickup_ticket_id);
CREATE INDEX pickup_calls_staff_idx ON pickup_calls (staff_id);
CREATE INDEX pickup_calls_store_idx ON pickup_calls (store_id, created_at);
CREATE TRIGGER pickup_calls_append_only BEFORE UPDATE OR DELETE ON pickup_calls FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE pickup_calls IS '水吧功能变更需求（2026-12-17）：吧台待取餐页每叫一次号一行（带操作编号，同一个编号原样重提返回原来的结果、不多记）；叫了几次 = 这张取餐号的行数；只追加；不存金额';
COMMENT ON COLUMN pickup_calls.pickup_ticket_id IS '叫的是哪一张取餐号（pickup_tickets.id）';
COMMENT ON COLUMN pickup_calls.client_key IS '叫号的操作编号：同一个编号原样重提返回原来的结果，用在别的取餐号上拒绝';
COMMENT ON COLUMN pickup_calls.staff_id IS '谁叫的号';
