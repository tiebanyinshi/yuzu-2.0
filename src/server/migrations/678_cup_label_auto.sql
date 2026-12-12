-- 水吧下单自动出杯贴（店主 2026-12-12，docs/HARDWARE.md 第 11.4 节）：水吧的单一下好，杯贴由服务器自动打到这家店选的那台标签机；
-- 打不出来的（标签机离线太久、没配好、被取消）在吧台页右栏列出来，能补打、能点「不用打了」。做法照厨房单（900）：先登记、后派发。
--   ① cup_label_settings：每家店一行，下单自动出杯贴打到哪台标签机（device_id 为空 = 不自动出）；保存带操作编号与页面看到的版本（同传菜方案 908）；
--   ② cup_label_tickets：要打的杯贴（一次下单一张）：下单的同一个事务里，这一单有水吧的饮品、店里配了标签机才登记，
--      记下登记时是水吧饮品的那几行出品单（kitchen_item_ids）；杯贴内容打的时候按这几行现读（退了的不打）。「不用打了」只能记一次；
--   ③ cup_label_prints：每一次打印（第一次、人点的补打），只追加；现在怎样看最近一次的打印任务（device_jobs，种类 cup_label，674 已加）。
-- 写入都带操作编号：自动派发的打印任务编号由服务端生成；补打的编号记在打印任务（device_jobs.client_key 唯一），「不用打了」的记在
-- cup_label_tickets.dismissed_key（部分唯一索引）；不进 idempotency_keys / op_fences 的类型约束。
-- 外键、CHECK 先 NOT VALID，679 再 VALIDATE；外键各建索引。
-- 风险已知：只建三张新表（没有旧数据），不改已有的表与数据。
-- 回滚：先 docs/rollback/679_cup_label_auto_validate.down.sql，再 docs/rollback/678_cup_label_auto.down.sql。

-- ───────────── ① 每家店的杯贴标签机 ─────────────
CREATE TABLE cup_label_settings (
  store_id    bigint PRIMARY KEY DEFAULT yuzu_store(),
  device_id   bigint,
  version     integer NOT NULL DEFAULT 0,
  op_key      uuid,
  updated_by  bigint NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE cup_label_settings ADD CONSTRAINT cup_label_settings_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE cup_label_settings ADD CONSTRAINT cup_label_settings_device_id_fkey FOREIGN KEY (device_id) REFERENCES devices (id) NOT VALID;
ALTER TABLE cup_label_settings ADD CONSTRAINT cup_label_settings_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE cup_label_settings ADD CONSTRAINT cup_label_settings_version_check CHECK (version >= 0) NOT VALID;
CREATE INDEX cup_label_settings_device_id_fk_idx ON cup_label_settings (device_id) WHERE device_id IS NOT NULL;
CREATE INDEX cup_label_settings_updated_by_fk_idx ON cup_label_settings (updated_by);
COMMENT ON TABLE cup_label_settings IS '水吧下单自动出杯贴（678）：这家店的杯贴打到哪台标签机（device_id 为空 = 不自动出）；改了只影响之后登记、还没交给打印机的杯贴。没有金额列';
COMMENT ON COLUMN cup_label_settings.version IS '每存一次加 1：存的时候带页面看到的版本，对不上的拒绝（别人先存了，或之前没收到结果的那次后到）';
COMMENT ON COLUMN cup_label_settings.op_key IS '最近一次保存的操作编号：同一编号原样重提按存好了算，内容不同拒绝';

-- ───────────── ② 要打的杯贴 ─────────────
CREATE TABLE cup_label_tickets (
  id                bigserial PRIMARY KEY,
  store_id          bigint NOT NULL DEFAULT yuzu_store(),
  order_no          text NOT NULL,
  kitchen_item_ids  bigint[] NOT NULL,
  business_date     date NOT NULL,
  created_by        bigint NOT NULL,
  created_at        timestamptz NOT NULL,
  dismissed_by      bigint,
  dismissed_at      timestamptz,
  dismissed_key     uuid
);
ALTER TABLE cup_label_tickets ADD CONSTRAINT cup_label_tickets_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE cup_label_tickets ADD CONSTRAINT cup_label_tickets_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE cup_label_tickets ADD CONSTRAINT cup_label_tickets_dismissed_by_fkey FOREIGN KEY (dismissed_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE cup_label_tickets ADD CONSTRAINT cup_label_tickets_order_no_check CHECK (char_length(order_no) BETWEEN 1 AND 40) NOT VALID;
ALTER TABLE cup_label_tickets ADD CONSTRAINT cup_label_tickets_items_check CHECK (cardinality(kitchen_item_ids) BETWEEN 1 AND 500) NOT VALID;
ALTER TABLE cup_label_tickets ADD CONSTRAINT cup_label_tickets_dismissed_check
  CHECK ((dismissed_by IS NULL) = (dismissed_at IS NULL) AND (dismissed_key IS NULL) = (dismissed_at IS NULL)) NOT VALID;
-- 一次下单一张（出品单号在一家店里不重复）
CREATE UNIQUE INDEX cup_label_tickets_order_uq ON cup_label_tickets (store_id, order_no);
CREATE UNIQUE INDEX cup_label_tickets_dismissed_key_uq ON cup_label_tickets (dismissed_key) WHERE dismissed_key IS NOT NULL;
-- 派发、吧台页的「没打出来」按登记时刻、营业日看
CREATE INDEX cup_label_tickets_created_idx ON cup_label_tickets (created_at);
CREATE INDEX cup_label_tickets_store_date_idx ON cup_label_tickets (store_id, business_date);
CREATE INDEX cup_label_tickets_created_by_fk_idx ON cup_label_tickets (created_by);
CREATE INDEX cup_label_tickets_dismissed_by_fk_idx ON cup_label_tickets (dismissed_by) WHERE dismissed_by IS NOT NULL;
COMMENT ON TABLE cup_label_tickets IS '水吧下单自动出杯贴（678）：要打的杯贴，一次下单一张；下单的事务里登记、派发任务交给标签机。没有金额列';
COMMENT ON COLUMN cup_label_tickets.order_no IS '出品单号（kitchen_items.order_no）';
COMMENT ON COLUMN cup_label_tickets.kitchen_item_ids IS '登记时这一单里水吧的饮品（出品单 id，加料不算）：打的时候按这几行现读，退了的不打';
COMMENT ON COLUMN cup_label_tickets.dismissed_at IS '有人点了「不用打了」（已经手写或用 F7 打过了），只能记一次';
COMMENT ON COLUMN cup_label_tickets.dismissed_key IS '「不用打了」的操作编号：同一个编号原样重提照样成功，用在别的杯贴拒绝';

-- ───────────── ③ 每一次打印 ─────────────
CREATE TABLE cup_label_prints (
  id          bigserial PRIMARY KEY,
  ticket_id   bigint NOT NULL,
  job_id      bigint NOT NULL,
  reason      text NOT NULL,
  created_by  bigint,
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE cup_label_prints ADD CONSTRAINT cup_label_prints_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES cup_label_tickets (id) NOT VALID;
ALTER TABLE cup_label_prints ADD CONSTRAINT cup_label_prints_job_id_fkey FOREIGN KEY (job_id) REFERENCES device_jobs (id) NOT VALID;
ALTER TABLE cup_label_prints ADD CONSTRAINT cup_label_prints_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE cup_label_prints ADD CONSTRAINT cup_label_prints_reason_check CHECK (reason IN ('first', 'manual')) NOT VALID;
CREATE UNIQUE INDEX cup_label_prints_job_uq ON cup_label_prints (job_id);
CREATE INDEX cup_label_prints_ticket_idx ON cup_label_prints (ticket_id, id DESC);
CREATE INDEX cup_label_prints_created_by_fk_idx ON cup_label_prints (created_by) WHERE created_by IS NOT NULL;
COMMENT ON TABLE cup_label_prints IS '水吧下单自动出杯贴（678）：杯贴的每一次打印（first 第一次 / manual 人点的补打），只追加';
COMMENT ON COLUMN cup_label_prints.created_by IS '人点的补打记是谁；系统自己排的第一次为空';

-- 只追加：杯贴与打印记录不能删；打印记录不能改；杯贴只能记一次「不用打了」
CREATE TRIGGER cup_label_tickets_no_delete BEFORE DELETE ON cup_label_tickets FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_delete();
CREATE TRIGGER cup_label_prints_no_delete BEFORE DELETE ON cup_label_prints FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_delete();
CREATE FUNCTION yuzu_cup_label_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'cup_label_prints' THEN
    RAISE EXCEPTION '杯贴的打印记录只追加，不能修改' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.store_id, NEW.order_no, NEW.kitchen_item_ids, NEW.business_date, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.store_id, OLD.order_no, OLD.kitchen_item_ids, OLD.business_date, OLD.created_by, OLD.created_at)
     OR (OLD.dismissed_at IS NOT NULL AND (NEW.dismissed_at, NEW.dismissed_by, NEW.dismissed_key) IS DISTINCT FROM (OLD.dismissed_at, OLD.dismissed_by, OLD.dismissed_key)) THEN
    RAISE EXCEPTION '杯贴只能记一次「不用打了」，别的不能改' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER cup_label_tickets_guard BEFORE UPDATE ON cup_label_tickets FOR EACH ROW EXECUTE FUNCTION yuzu_cup_label_guard();
CREATE TRIGGER cup_label_prints_guard BEFORE UPDATE ON cup_label_prints FOR EACH ROW EXECUTE FUNCTION yuzu_cup_label_guard();
