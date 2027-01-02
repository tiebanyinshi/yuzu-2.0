-- 水吧杯贴按档口分机出纸（店主 2027-01-01，docs/HARDWARE.md 第 11.4 节）：
--   ① 新增 cup_label_station_printers：按门店与水吧/果吧档口绑定独立标签打印机（例如「水吧-奶茶」→ 奶茶标签机、
--      「水吧-咖啡」→ 咖啡标签机）；未单独绑定的档口仍回退到门店默认杯贴标签机（cup_label_settings.device_id）。
--   ② 为 cup_label_tickets 新增可空列 station_id（历史旧行与走门店默认杯贴机的票为空；按档口拆出的票记对应档口），
--      将唯一索引由 (store_id, order_no) 扩展为 (store_id, order_no, coalesce(station_id, 0::bigint))，支持同一单同时点多档口时
--      按档口拆票独立派发、独立排队与补打；同步更新 yuzu_cup_label_guard() 保护 station_id 不可修改。
-- 外键先 NOT VALID，由 1202_cup_label_station_printers_validate.sql 无事务 VALIDATE；外键各建索引。
-- 不改任何已有业务数据与账本。
-- 回滚：先 docs/rollback/1202_cup_label_station_printers_validate.down.sql，再 docs/rollback/1201_cup_label_station_printers.down.sql。

-- ───────────── ① 按门店、按档口绑定的杯贴标签机 ─────────────
CREATE TABLE cup_label_station_printers (
  store_id    bigint NOT NULL DEFAULT yuzu_store(),
  station_id  bigint NOT NULL,
  device_id   bigint NOT NULL,
  updated_by  bigint NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, station_id)
);

ALTER TABLE cup_label_station_printers
  ADD CONSTRAINT cup_label_station_printers_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE cup_label_station_printers
  ADD CONSTRAINT cup_label_station_printers_station_id_fkey FOREIGN KEY (station_id) REFERENCES kitchen_stations (id) NOT VALID;
ALTER TABLE cup_label_station_printers
  ADD CONSTRAINT cup_label_station_printers_device_id_fkey FOREIGN KEY (device_id) REFERENCES devices (id) NOT VALID;
ALTER TABLE cup_label_station_printers
  ADD CONSTRAINT cup_label_station_printers_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES staff (id) NOT VALID;

CREATE INDEX cup_label_station_printers_station_id_fk_idx ON cup_label_station_printers (station_id);
CREATE INDEX cup_label_station_printers_device_id_fk_idx ON cup_label_station_printers (device_id);
CREATE INDEX cup_label_station_printers_updated_by_fk_idx ON cup_label_station_printers (updated_by);

COMMENT ON TABLE cup_label_station_printers IS '水吧下单自动出杯贴按档口分机（1201）：门店为各个水吧/果吧档口单独绑定的标签打印机；未单独绑定的档口走 cup_label_settings.device_id 默认机。没有金额列';
COMMENT ON COLUMN cup_label_station_printers.station_id IS '水吧或果吧出品档口（kitchen_stations.id）';
COMMENT ON COLUMN cup_label_station_printers.device_id IS '该档口对应的标签打印机（devices.id，kind = label_printer）';

-- ───────────── ② 杯贴任务表支持同一单按档口拆票 ─────────────
ALTER TABLE cup_label_tickets ADD COLUMN station_id bigint;
ALTER TABLE cup_label_tickets
  ADD CONSTRAINT cup_label_tickets_station_id_fkey FOREIGN KEY (station_id) REFERENCES kitchen_stations (id) NOT VALID;
CREATE INDEX cup_label_tickets_station_id_fk_idx ON cup_label_tickets (station_id) WHERE station_id IS NOT NULL;

CREATE UNIQUE INDEX cup_label_tickets_order_station_uq ON cup_label_tickets (store_id, order_no, coalesce(station_id, 0::bigint));
DROP INDEX cup_label_tickets_order_uq;

COMMENT ON TABLE cup_label_tickets IS '水吧下单自动出杯贴（678、1201）：要打的杯贴任务；未分档口或走默认机的 station_id 为空（整单一张），按档口单独配标签机的按档口各拆一张。没有金额列';
COMMENT ON COLUMN cup_label_tickets.station_id IS '按档口单独配了杯贴标签机时记对应档口（kitchen_stations.id）；空表示走门店默认杯贴标签机（cup_label_settings.device_id）';

-- ───────────── ③ 保护新增 station_id 不可修改 ─────────────
CREATE OR REPLACE FUNCTION yuzu_cup_label_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'cup_label_prints' THEN
    RAISE EXCEPTION '杯贴的打印记录只追加，不能修改' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.store_id, NEW.order_no, NEW.station_id, NEW.kitchen_item_ids, NEW.business_date, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.store_id, OLD.order_no, OLD.station_id, OLD.kitchen_item_ids, OLD.business_date, OLD.created_by, OLD.created_at)
     OR (OLD.dismissed_at IS NOT NULL AND (NEW.dismissed_at, NEW.dismissed_by, NEW.dismissed_key) IS DISTINCT FROM (OLD.dismissed_at, OLD.dismissed_by, OLD.dismissed_key)) THEN
    RAISE EXCEPTION '杯贴只能记一次「不用打了」，别的不能改' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
