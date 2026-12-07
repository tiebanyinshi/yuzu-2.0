-- 餐厅第 2 批（店主 2026-12-06、12-07，docs/DINING_BUFFET_ROOM.md 第 5 节）：总档口与分档口、传菜单。
--   kitchen_stations.parent_id：上级档口（只一层：总档口下面挂分档口；档口全公司一套）；
--   kitchen_pass_settings：这家店的传菜方案（不出传菜单 / 传菜口 / 区域，ZB3）；没有这一行的按不出；
--   kitchen_pass_printers：方案「传菜口」：总档口（没有上级的档口）在这家店的传菜口打印机，出一样的总单；
--   kitchen_area_printers：方案「区域」：桌台区域在这家店的打印机（'' 为「其他」：手牌、送房、没分区的桌，ZB16），这一单全部的菜合成一张（ZB15）；
--   kitchen_tickets 分种类与路线：
--     kind  station 独立档口一单一张（第 1 批的）/ master 总单（它和它管着的分档口的菜，station_ids 记下单时算进来的档口）/
--           dish 分档口一道菜一张（同一单同一道菜 1 张，ZB12；临时项目没有菜品，记出品单）/ order 整单（区域单）/
--           change 退菜、加急、起菜的小单（ZB17：内容是当时的快照，ref_ticket_id 是它补哪一张原单，打到原单那台）；
--     route station 档口的出单打印机 / pass 传菜口打印机 / area 区域打印机。打到哪台照第 1 批，打的时候按路线现查本店配的。
-- 新外键、新约束先 NOT VALID，903 再单独 VALIDATE。厨房单的唯一约束从「单号 + 档口」换成「单号 + 种类 + 路线 + 档口 + 菜」。
-- 风险已知：新建三张表；两张已有表各加几列（有默认值，不改已有行的值）；厨房单换一个唯一索引、换防改触发器。
-- 回滚：docs/rollback/903_kitchen_pass_validate.down.sql、docs/rollback/902_kitchen_pass.down.sql。

ALTER TABLE kitchen_stations ADD COLUMN parent_id bigint;
ALTER TABLE kitchen_stations ADD CONSTRAINT kitchen_stations_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES kitchen_stations (id) NOT VALID;
ALTER TABLE kitchen_stations ADD CONSTRAINT kitchen_stations_parent_check CHECK (parent_id IS NULL OR parent_id <> id) NOT VALID;
-- 档口一共几十行
CREATE INDEX kitchen_stations_parent_idx ON kitchen_stations (parent_id) WHERE parent_id IS NOT NULL;

CREATE TABLE kitchen_pass_settings (
  store_id    bigint PRIMARY KEY DEFAULT yuzu_store() REFERENCES stores (id),
  mode        text NOT NULL CHECK (mode IN ('none', 'pass', 'area')),
  updated_by  bigint NOT NULL REFERENCES staff (id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX kitchen_pass_settings_updated_by_idx ON kitchen_pass_settings (updated_by);
COMMENT ON TABLE kitchen_pass_settings IS '餐厅第 2 批：这家店的传菜方案（none 不出传菜单 / pass 传菜口 / area 区域）；没有这一行的按不出；切换只影响之后下的单；不存金额';

CREATE TABLE kitchen_pass_printers (
  store_id    bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  station_id  bigint NOT NULL REFERENCES kitchen_stations (id),
  device_id   bigint NOT NULL REFERENCES devices (id),
  updated_by  bigint NOT NULL REFERENCES staff (id),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, station_id)
);
CREATE INDEX kitchen_pass_printers_station_idx ON kitchen_pass_printers (station_id);
CREATE INDEX kitchen_pass_printers_device_idx ON kitchen_pass_printers (device_id);
CREATE INDEX kitchen_pass_printers_updated_by_idx ON kitchen_pass_printers (updated_by);
COMMENT ON TABLE kitchen_pass_printers IS '餐厅第 2 批：传菜方案「传菜口」：总档口（没有上级的档口）在这家店的传菜口打印机，出一样的总单；不存金额';

CREATE TABLE kitchen_area_printers (
  store_id    bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  -- 桌台的区域（dining_tables.area）；'' 为「其他」：手牌、送房、没分区的桌，和配了区域却没配打印机的
  area        text NOT NULL CHECK (char_length(area) <= 12),
  device_id   bigint NOT NULL REFERENCES devices (id),
  updated_by  bigint NOT NULL REFERENCES staff (id),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, area)
);
CREATE INDEX kitchen_area_printers_device_idx ON kitchen_area_printers (device_id);
CREATE INDEX kitchen_area_printers_updated_by_idx ON kitchen_area_printers (updated_by);
COMMENT ON TABLE kitchen_area_printers IS '餐厅第 2 批：传菜方案「区域」：桌台区域在这家店的打印机（area 为空串是「其他」），一单全部的菜合成一张；不存金额';

ALTER TABLE kitchen_tickets ADD COLUMN kind text NOT NULL DEFAULT 'station';
ALTER TABLE kitchen_tickets ADD COLUMN route text NOT NULL DEFAULT 'station';
ALTER TABLE kitchen_tickets ADD COLUMN station_ids bigint[];
ALTER TABLE kitchen_tickets ADD COLUMN item_id bigint;
ALTER TABLE kitchen_tickets ADD COLUMN kitchen_item_id bigint;
ALTER TABLE kitchen_tickets ADD COLUMN area text;
ALTER TABLE kitchen_tickets ADD COLUMN ref_ticket_id bigint;
ALTER TABLE kitchen_tickets ADD COLUMN change_kind text;
ALTER TABLE kitchen_tickets ADD COLUMN change_lines jsonb;
ALTER TABLE kitchen_tickets ADD COLUMN change_note text;
-- 区域单（一单全部的菜）不属于哪一个档口
ALTER TABLE kitchen_tickets ALTER COLUMN station_id DROP NOT NULL;
ALTER TABLE kitchen_tickets ADD CONSTRAINT kitchen_tickets_item_id_fkey FOREIGN KEY (item_id) REFERENCES service_items (id) NOT VALID;
ALTER TABLE kitchen_tickets ADD CONSTRAINT kitchen_tickets_kitchen_item_id_fkey FOREIGN KEY (kitchen_item_id) REFERENCES kitchen_items (id) NOT VALID;
ALTER TABLE kitchen_tickets ADD CONSTRAINT kitchen_tickets_ref_ticket_id_fkey FOREIGN KEY (ref_ticket_id) REFERENCES kitchen_tickets (id) NOT VALID;
ALTER TABLE kitchen_tickets ADD CONSTRAINT kitchen_tickets_kind_check CHECK (
  kind IN ('station', 'master', 'dish', 'order', 'change')
  AND route IN ('station', 'pass', 'area')
  -- 路线与打到哪：档口、传菜口按档口找；区域按区域找，不属于哪个档口
  AND (station_id IS NULL) = (route = 'area')
  AND (area IS NULL) = (route <> 'area')
  AND (area IS NULL OR char_length(area) <= 12)
  -- 分单：一道菜（菜品，或没有菜品的临时项目记出品单），只打在档口
  AND (kind <> 'dish' OR (route = 'station' AND (item_id IS NULL) <> (kitchen_item_id IS NULL)))
  AND (kind = 'dish' OR (item_id IS NULL AND kitchen_item_id IS NULL))
  -- 总单记下单时算进来的档口；整单只打在区域
  AND (kind <> 'master' OR station_ids IS NOT NULL)
  AND (kind <> 'order' OR route = 'area')
  -- 小单：补哪一张原单、退菜 / 加急 / 起菜、当时的快照
  AND (kind = 'change') = (ref_ticket_id IS NOT NULL)
  AND (kind = 'change') = (change_kind IS NOT NULL AND change_lines IS NOT NULL)
  AND (change_kind IS NULL OR change_kind IN ('void', 'urgent', 'fire'))
  AND (change_note IS NULL OR (kind = 'change' AND char_length(change_note) <= 200))
) NOT VALID;
DROP INDEX kitchen_tickets_order_station_uq;
-- 厨房单一天几百行
CREATE UNIQUE INDEX kitchen_tickets_target_uq ON kitchen_tickets (order_no, kind, route, coalesce(station_id, 0), coalesce(item_id, 0), coalesce(kitchen_item_id, 0))
  WHERE kind <> 'change';
CREATE INDEX kitchen_tickets_item_idx ON kitchen_tickets (item_id) WHERE item_id IS NOT NULL;
CREATE INDEX kitchen_tickets_kitchen_item_idx ON kitchen_tickets (kitchen_item_id) WHERE kitchen_item_id IS NOT NULL;
CREATE INDEX kitchen_tickets_ref_idx ON kitchen_tickets (ref_ticket_id) WHERE ref_ticket_id IS NOT NULL;
-- 退菜、加急、起菜时按单号找这一单打过的原单
CREATE INDEX kitchen_tickets_order_idx ON kitchen_tickets (order_no);

-- 防改：新加的列也只在登记时写（「不用打了」照旧只能记一次）
CREATE OR REPLACE FUNCTION yuzu_kitchen_ticket_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'kitchen_ticket_prints' THEN
    RAISE EXCEPTION '厨房单的打印记录只追加，不能修改' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.store_id, NEW.order_no, NEW.station_id, NEW.business_date, NEW.created_by, NEW.created_at,
      NEW.kind, NEW.route, NEW.station_ids, NEW.item_id, NEW.kitchen_item_id, NEW.area, NEW.ref_ticket_id, NEW.change_kind, NEW.change_lines, NEW.change_note)
     IS DISTINCT FROM (OLD.id, OLD.store_id, OLD.order_no, OLD.station_id, OLD.business_date, OLD.created_by, OLD.created_at,
      OLD.kind, OLD.route, OLD.station_ids, OLD.item_id, OLD.kitchen_item_id, OLD.area, OLD.ref_ticket_id, OLD.change_kind, OLD.change_lines, OLD.change_note)
     OR (OLD.dismissed_at IS NOT NULL AND (NEW.dismissed_at, NEW.dismissed_by, NEW.dismissed_key) IS DISTINCT FROM (OLD.dismissed_at, OLD.dismissed_by, OLD.dismissed_key)) THEN
    RAISE EXCEPTION '厨房单只能记一次「不用打了」，别的不能改' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON TABLE kitchen_tickets IS '餐厅第 1、2 批：要打的厨房单（独立档口一单一张、总单、分档口一道菜一张、传菜口总单、区域整单、退菜加急起菜的小单），下单（或退菜、加急、起菜）的事务里登记、派发任务交给打印机；不存金额';
