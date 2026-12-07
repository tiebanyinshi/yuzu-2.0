-- 1206-05 项目配可用房型与房间号，房态中心推荐房间、排队等房（店主 2026-12-06《1206 需求》第 5 条，docs/ROOM_WAITS.md）：
--   · 收银项目加「可用房型」room_category_ids（room_categories.id 的数组）与「可用房间」room_space_ids（spaces.id 的数组），默认空；
--     两样都空 = 不限房（与升级前一样）；配了的只能在这几类房、这几间房里登记（房态中心只列这些、服务端也拦）；
--   · 排队等房 room_waits：没有能做这个项目的空房时客人排队；房间空出来（清洁完成、床位下钟）时按排队先后把房间留给项目对得上的
--     排最前的那位（status = held、held_space_id），房态中心提醒前台去安排；技师照旧由前台 / 钟房派。只记排队与留房，不挂账、不存金额。
-- 新表的约束直接写；项目两列有默认值、不加约束（个数上限、编号是否存在由服务端核对）。操作编号记在 client_key（唯一），不加操作编号类型。
-- 风险已知：只加列（有默认值，不重写表）、新建一张表，不改已有数据。回滚：docs/rollback/871_item_rooms.down.sql。

ALTER TABLE service_items ADD COLUMN room_category_ids bigint[] NOT NULL DEFAULT '{}';
ALTER TABLE service_items ADD COLUMN room_space_ids bigint[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN service_items.room_category_ids IS '可用房型（1206-05，room_categories.id）：整类房都能做；与 room_space_ids 都空 = 不限房';
COMMENT ON COLUMN service_items.room_space_ids IS '可用房间（1206-05，spaces.id）：单独勾的房间、床位；与 room_category_ids 都空 = 不限房';

CREATE TABLE room_waits (
  id            bigserial PRIMARY KEY,
  store_id      bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  client_key    uuid NOT NULL,
  visit_id      bigint NOT NULL REFERENCES visits (id),
  item_id       bigint NOT NULL REFERENCES service_items (id),
  tier          text CHECK (tier IN ('standard', 'professional', 'premium')),
  status        text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'held', 'done', 'cancelled', 'left')),
  held_space_id bigint REFERENCES spaces (id),
  held_at       timestamptz,
  created_by    bigint NOT NULL REFERENCES staff (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  ended_at      timestamptz,
  ended_by      bigint REFERENCES staff (id),
  CHECK (status <> 'held' OR (held_space_id IS NOT NULL AND held_at IS NOT NULL)),
  CHECK (status <> 'waiting' OR (held_space_id IS NULL AND held_at IS NULL)),
  CHECK ((status IN ('waiting', 'held')) = (ended_at IS NULL))
);
COMMENT ON TABLE room_waits IS '排队等房（1206-05）：没有能做这个项目的空房时客人排队，房间空出来时按排队先后留给项目对得上的那位；只记排队与留房，不挂账、不存金额';
COMMENT ON COLUMN room_waits.client_key IS '排进去时的操作编号（同一编号原样重提返回这一行）';
COMMENT ON COLUMN room_waits.visit_id IS '哪位客人（来访）；一位客人同时只排一个';
COMMENT ON COLUMN room_waits.item_id IS '要做的项目（按它的可用房型、可用房间找房）';
COMMENT ON COLUMN room_waits.tier IS '选了的档次（双价项目的专业价 / 资深价；安排时带上，可改）';
COMMENT ON COLUMN room_waits.status IS 'waiting 排着 / held 有房间留给他了（held_space_id）/ done 已安排进房 / cancelled 前台取消 / left 客人已结账离店';
COMMENT ON COLUMN room_waits.held_space_id IS '留给他的房间（房间空出来时按排队先后留；别的客人不能登记进这间房，直到安排、取消或房间又不空了——那时放回排队、这一列清空）；安排、取消、离店以后留着当记录';
COMMENT ON COLUMN room_waits.held_at IS '什么时候留的房';
COMMENT ON COLUMN room_waits.ended_at IS '安排进房、取消或客人离店的时刻';
CREATE UNIQUE INDEX room_waits_client_key_uq ON room_waits (client_key);
CREATE UNIQUE INDEX room_waits_open_visit_uq ON room_waits (visit_id) WHERE status IN ('waiting', 'held');
CREATE UNIQUE INDEX room_waits_held_space_uq ON room_waits (held_space_id) WHERE status = 'held';
CREATE INDEX room_waits_open_idx ON room_waits (store_id, id) WHERE status IN ('waiting', 'held');
CREATE INDEX room_waits_visit_id_fk_idx ON room_waits (visit_id);
CREATE INDEX room_waits_item_id_fk_idx ON room_waits (item_id);
CREATE INDEX room_waits_held_space_id_fk_idx ON room_waits (held_space_id) WHERE held_space_id IS NOT NULL;
CREATE INDEX room_waits_created_by_fk_idx ON room_waits (created_by);
CREATE INDEX room_waits_ended_by_fk_idx ON room_waits (ended_by) WHERE ended_by IS NOT NULL;
