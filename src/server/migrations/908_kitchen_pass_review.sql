-- 餐厅第 2 批的审查修正（Codex #288 第 1 轮，docs/DINING_BUFFET_ROOM.md 第 5.1 节）：
--   kitchen_pass_settings.version、op_key：存传菜方案带操作编号与页面看到的版本号（AGENTS.md 开发约定「写操作带操作编号」）。
--     版本对不上（别人先存了，或之前没收到结果的那一次后到）拒绝，晚到的旧请求盖不掉后来存的；同一编号原样重提按存好了算；
--   kitchen_tickets.device_id：退菜、加急、起菜的小单打到哪台（ZB17「打过这道菜的每台都出」）。登记时按原单实际交出去的打印任务记下打印机，
--     不再按现在的配置找：原单打出去以后后台改了打印机、或者原单补打到了别台，小单照样到原来出纸的那台。只有小单有。
-- 新外键、新约束先 NOT VALID，909 再单独 VALIDATE。
-- 风险已知：两张已有表加列（有默认值或可空，不改已有行的值）；换防改触发器。
-- 回滚：docs/rollback/909_kitchen_pass_review_validate.down.sql、docs/rollback/908_kitchen_pass_review.down.sql。

ALTER TABLE kitchen_pass_settings ADD COLUMN version integer NOT NULL DEFAULT 0;
ALTER TABLE kitchen_pass_settings ADD COLUMN op_key uuid;
COMMENT ON COLUMN kitchen_pass_settings.version IS '每存一次加 1：存的时候带页面看到的版本，对不上的拒绝（别人先存了，或之前没收到结果的那次后到）';
COMMENT ON COLUMN kitchen_pass_settings.op_key IS '最近一次保存的操作编号：同一编号原样重提按存好了算，内容不同拒绝';

ALTER TABLE kitchen_tickets ADD COLUMN device_id bigint;
ALTER TABLE kitchen_tickets ADD CONSTRAINT kitchen_tickets_device_id_fkey FOREIGN KEY (device_id) REFERENCES devices (id) NOT VALID;
ALTER TABLE kitchen_tickets ADD CONSTRAINT kitchen_tickets_device_check CHECK (device_id IS NULL OR kind = 'change') NOT VALID;
-- 厨房单一天几百行
CREATE INDEX kitchen_tickets_device_idx ON kitchen_tickets (device_id) WHERE device_id IS NOT NULL;
COMMENT ON COLUMN kitchen_tickets.device_id IS '小单（kind = change）打到哪台：登记时原单实际交出去过的打印机（ZB17）；别的厨房单为空，按路线现查本店配的';

-- 防改：新加的列也只在登记时写（「不用打了」照旧只能记一次）
CREATE OR REPLACE FUNCTION yuzu_kitchen_ticket_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'kitchen_ticket_prints' THEN
    RAISE EXCEPTION '厨房单的打印记录只追加，不能修改' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.store_id, NEW.order_no, NEW.station_id, NEW.business_date, NEW.created_by, NEW.created_at,
      NEW.kind, NEW.route, NEW.station_ids, NEW.item_id, NEW.kitchen_item_id, NEW.area, NEW.ref_ticket_id, NEW.change_kind, NEW.change_lines, NEW.change_note, NEW.device_id)
     IS DISTINCT FROM (OLD.id, OLD.store_id, OLD.order_no, OLD.station_id, OLD.business_date, OLD.created_by, OLD.created_at,
      OLD.kind, OLD.route, OLD.station_ids, OLD.item_id, OLD.kitchen_item_id, OLD.area, OLD.ref_ticket_id, OLD.change_kind, OLD.change_lines, OLD.change_note, OLD.device_id)
     OR (OLD.dismissed_at IS NOT NULL AND (NEW.dismissed_at, NEW.dismissed_by, NEW.dismissed_key) IS DISTINCT FROM (OLD.dismissed_at, OLD.dismissed_by, OLD.dismissed_key)) THEN
    RAISE EXCEPTION '厨房单只能记一次「不用打了」，别的不能改' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
