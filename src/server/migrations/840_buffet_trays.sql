-- 8.3.88 后厨完善 · 自助餐托盘（店主 2026-12-05「厨房要怎么完善」，docs/KITCHEN_OVERVIEW.md 第 2.2 节）：
--   自助餐台上的每个托盘（菜盘）一条，楼面看到快空了点「低了」，后厨补好了点「补满了」；后厨总览上按最后一次是什么、隔了多久上色。
--   buffet_trays：托盘名单（后台「餐饮 → 档口与出品」里加、停用；不删，历史照常显示）；
--   buffet_tray_events：低了 / 补满了，只追加；「现在怎样」取每个托盘最新的一条，不另存状态（不冗余）。
-- 风险已知：只新建两张表，不动已有的表与数据。回滚：docs/rollback/840_buffet_trays.down.sql。

CREATE TABLE buffet_trays (
  id          bigserial PRIMARY KEY,
  store_id    bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  name        text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 16),
  sort_order  integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active      boolean NOT NULL DEFAULT true,
  created_by  bigint NOT NULL REFERENCES staff (id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
-- 同一家店在用的托盘不重名（停用的可以再用这个名字）
CREATE UNIQUE INDEX buffet_trays_active_name_uq ON buffet_trays (store_id, name) WHERE active;
COMMENT ON TABLE buffet_trays IS '8.3.88 自助餐托盘：自助餐台上的每个托盘（菜盘）；停用不删';
COMMENT ON COLUMN buffet_trays.name IS '托盘名，例如「红烧肉」「水果」，1–16 个字';

CREATE TABLE buffet_tray_events (
  id          bigserial PRIMARY KEY,
  tray_id     bigint NOT NULL REFERENCES buffet_trays (id),
  kind        text NOT NULL CHECK (kind IN ('low', 'refilled')),
  client_key  uuid NOT NULL UNIQUE,
  staff_id    bigint NOT NULL REFERENCES staff (id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX buffet_tray_events_tray_idx ON buffet_tray_events (tray_id, id DESC);
CREATE TRIGGER buffet_tray_events_append_only BEFORE UPDATE OR DELETE ON buffet_tray_events FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE buffet_tray_events IS '8.3.88 自助餐托盘的「低了 / 补满了」，只追加；托盘现在怎样取最新的一条';
COMMENT ON COLUMN buffet_tray_events.kind IS 'low 楼面报快空了 / refilled 后厨补满了';
COMMENT ON COLUMN buffet_tray_events.client_key IS '操作编号：同一次点击重发只记一条';
