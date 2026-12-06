-- 餐厅第 1 批（店主 2026-12-06，docs/DINING_BUFFET_ROOM.md 第 4 节）：厨房打印与防漏单。
--   kitchen_stations.printer_device_id：档口的出单打印机（可空：不出纸单，照旧看屏）；
--   kitchen_tickets：要打的厨房单（先登记、后派发）：下单的同一个事务里给有打印机的档口各插一行（一次下单一个档口一张），
--     之后重启、打印机离线、断网都只会晚打不会丢；「不用打了」只能记一次。菜不另存，打的时候按出品单号、档口从出品单现读；
--   kitchen_ticket_prints：每一次打印（第一次、缺纸回补、上次没打完自动重打、人点的补打），只追加；现在怎样看最近一次的打印任务；
--   打印任务（device_jobs）的种类在当时的表达式上追加 kitchen_ticket。
-- 新外键、新约束先 NOT VALID，871 再单独 VALIDATE。
-- 风险已知：新建两张表；档口加一列（可空）；换一条 CHECK。不改已有的行。
-- 回滚：docs/rollback/871_kitchen_tickets_validate.down.sql、docs/rollback/870_kitchen_tickets.down.sql。

ALTER TABLE kitchen_stations ADD COLUMN printer_device_id bigint;
ALTER TABLE kitchen_stations ADD CONSTRAINT kitchen_stations_printer_device_fk FOREIGN KEY (printer_device_id) REFERENCES devices (id) NOT VALID;
CREATE INDEX kitchen_stations_printer_device_idx ON kitchen_stations (printer_device_id) WHERE printer_device_id IS NOT NULL;
COMMENT ON COLUMN kitchen_stations.printer_device_id IS '餐厅第 1 批：档口的出单打印机（小票机）；空为不出纸单，照旧看屏';

DO $$
DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conrelid = 'device_jobs'::regclass AND conname = 'device_jobs_kind_check';
  ALTER TABLE device_jobs DROP CONSTRAINT device_jobs_kind_check;
  EXECUTE format('ALTER TABLE device_jobs ADD CONSTRAINT device_jobs_kind_check CHECK ((%s) OR kind = %L) NOT VALID',
                 substring(def FROM '^CHECK \((.*)\)$'), 'kitchen_ticket');
END $$;

CREATE TABLE kitchen_tickets (
  id             bigserial PRIMARY KEY,
  store_id       bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  order_no       text NOT NULL CHECK (char_length(order_no) BETWEEN 1 AND 40),
  station_id     bigint NOT NULL REFERENCES kitchen_stations (id),
  business_date  date NOT NULL,
  created_by     bigint NOT NULL REFERENCES staff (id),
  created_at     timestamptz NOT NULL,
  dismissed_by   bigint REFERENCES staff (id),
  dismissed_at   timestamptz,
  dismissed_key  uuid,
  CONSTRAINT kitchen_tickets_dismissed_check CHECK ((dismissed_by IS NULL) = (dismissed_at IS NULL) AND (dismissed_key IS NULL) = (dismissed_at IS NULL))
);
CREATE UNIQUE INDEX kitchen_tickets_order_station_uq ON kitchen_tickets (order_no, station_id);
CREATE INDEX kitchen_tickets_station_idx ON kitchen_tickets (station_id);
CREATE INDEX kitchen_tickets_store_date_idx ON kitchen_tickets (store_id, business_date);
CREATE INDEX kitchen_tickets_created_by_idx ON kitchen_tickets (created_by);
CREATE INDEX kitchen_tickets_dismissed_by_idx ON kitchen_tickets (dismissed_by) WHERE dismissed_by IS NOT NULL;
CREATE UNIQUE INDEX kitchen_tickets_dismissed_key_uq ON kitchen_tickets (dismissed_key) WHERE dismissed_key IS NOT NULL;
-- 派发任务、横幅只看最近 24 小时下的单
CREATE INDEX kitchen_tickets_created_idx ON kitchen_tickets (created_at);
COMMENT ON TABLE kitchen_tickets IS '餐厅第 1 批：要打的厨房单（一次下单一个档口一张），下单的事务里登记、派发任务交给打印机；不存金额';
COMMENT ON COLUMN kitchen_tickets.order_no IS '出品单号（kitchen_items.order_no），打的时候按它与档口现读出品单';
COMMENT ON COLUMN kitchen_tickets.dismissed_at IS '有人点了「不用打了」（厨房已照屏做了），只能记一次';
COMMENT ON COLUMN kitchen_tickets.dismissed_key IS '「不用打了」的操作编号：同一个编号原样重提照样成功，用在别的厨房单拒绝';

CREATE TABLE kitchen_ticket_prints (
  id          bigserial PRIMARY KEY,
  ticket_id   bigint NOT NULL REFERENCES kitchen_tickets (id),
  job_id      bigint NOT NULL UNIQUE REFERENCES device_jobs (id),
  reason      text NOT NULL CHECK (reason IN ('first', 'paper_out', 'interrupted', 'manual')),
  created_by  bigint REFERENCES staff (id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX kitchen_ticket_prints_ticket_idx ON kitchen_ticket_prints (ticket_id, id DESC);
CREATE INDEX kitchen_ticket_prints_created_by_idx ON kitchen_ticket_prints (created_by) WHERE created_by IS NOT NULL;
COMMENT ON TABLE kitchen_ticket_prints IS '餐厅第 1 批：厨房单的每一次打印（第一次 / 缺纸回补 / 上次没打完自动重打 / 人点的补打），只追加';
COMMENT ON COLUMN kitchen_ticket_prints.created_by IS '人点的补打记是谁；系统自己排的（第一次、缺纸回补、自动重打）为空';

-- 只追加：不能删、不能改
CREATE TRIGGER kitchen_ticket_prints_no_delete BEFORE DELETE ON kitchen_ticket_prints FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_delete();
CREATE TRIGGER kitchen_tickets_no_delete BEFORE DELETE ON kitchen_tickets FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_delete();
CREATE FUNCTION yuzu_kitchen_ticket_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'kitchen_ticket_prints' THEN
    RAISE EXCEPTION '厨房单的打印记录只追加，不能修改' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.store_id, NEW.order_no, NEW.station_id, NEW.business_date, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.store_id, OLD.order_no, OLD.station_id, OLD.business_date, OLD.created_by, OLD.created_at)
     OR (OLD.dismissed_at IS NOT NULL AND (NEW.dismissed_at, NEW.dismissed_by, NEW.dismissed_key) IS DISTINCT FROM (OLD.dismissed_at, OLD.dismissed_by, OLD.dismissed_key)) THEN
    RAISE EXCEPTION '厨房单只能记一次「不用打了」，别的不能改' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER kitchen_tickets_guard BEFORE UPDATE ON kitchen_tickets FOR EACH ROW EXECUTE FUNCTION yuzu_kitchen_ticket_guard();
CREATE TRIGGER kitchen_ticket_prints_guard BEFORE UPDATE ON kitchen_ticket_prints FOR EACH ROW EXECUTE FUNCTION yuzu_kitchen_ticket_guard();
