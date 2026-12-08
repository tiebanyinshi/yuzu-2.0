-- 餐厅第 3 批：自助餐平板（店主 2026-12-06、12-07，docs/DINING_BUFFET_ROOM.md 第 5.2 节，ZB1、ZB18–ZB25）：
--   table_sessions.kind：这次开台是收费台（regular）还是自助桌（buffet）。开台时按桌所在区域是不是自助餐区定（设置在电子菜单的设置里，各店一份），
--     之后不变（防改触发器管到这一列）；自助桌的菜照价记、同一笔里自动折成 0（单项打折表里的「自助」），清台时与账单一起结束，不进收银；
--   emenu_orders.table_session_id：平板只填桌号、没填手牌的单记在哪次开台（ZB1）；visit_id 改成可空，两样有且只有一个；
--   emenu_orders.placed_at：平板上点「下单」的那一刻（平板的时钟），断网存在平板上、网通后补发的单靠它在厨房单头写「断网补单 · 平板 12:03 下的」（3b）。
-- 新外键、新约束先 NOT VALID，905 再单独 VALIDATE。不加操作编号类型（平板只填桌号的单照旧用 bill_post）。
-- 风险已知：两张已有表加列（有默认值或可空，不改已有行的值）；emenu_orders.visit_id 放宽为可空（已有行都有值）；换开台的防改触发器（只多管一列）。
-- 回滚：docs/rollback/905_buffet_tables_validate.down.sql、docs/rollback/904_buffet_tables.down.sql。

ALTER TABLE table_sessions ADD COLUMN kind text NOT NULL DEFAULT 'regular';
ALTER TABLE table_sessions ADD CONSTRAINT table_sessions_kind_check CHECK (kind IN ('regular', 'buffet')) NOT VALID;
COMMENT ON COLUMN table_sessions.kind IS '收费台 regular / 自助桌 buffet：开台时按桌所在区域是不是自助餐区定，之后不变；自助桌的菜同一笔里自动折成 0，清台时结束、不进收银';

ALTER TABLE emenu_orders ALTER COLUMN visit_id DROP NOT NULL;
ALTER TABLE emenu_orders ADD COLUMN table_session_id bigint;
ALTER TABLE emenu_orders ADD CONSTRAINT emenu_orders_table_session_id_fkey FOREIGN KEY (table_session_id) REFERENCES table_sessions (id) NOT VALID;
ALTER TABLE emenu_orders ADD CONSTRAINT emenu_orders_owner_check CHECK ((visit_id IS NULL) <> (table_session_id IS NULL)) NOT VALID;
CREATE INDEX emenu_orders_table_session_idx ON emenu_orders (table_session_id) WHERE table_session_id IS NOT NULL;
ALTER TABLE emenu_orders ADD COLUMN placed_at timestamptz;
COMMENT ON COLUMN emenu_orders.visit_id IS '填了手牌的单：记在这位客人的来访上（与 table_session_id 有且只有一个）';
COMMENT ON COLUMN emenu_orders.table_session_id IS '只填桌号、没填手牌的单：记在这张桌的这次开台上（自助桌，ZB1）';
COMMENT ON COLUMN emenu_orders.placed_at IS '平板上点「下单」的那一刻（平板的时钟）；比门店系统收到早得多的是断网存在平板上、网通后补发的单。老的单为空';

-- 防改：开台是收费台还是自助桌，开了以后不能改
CREATE OR REPLACE FUNCTION yuzu_table_session_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '开台记录禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.session_no, NEW.bill_id, NEW.business_date, NEW.opened_at, NEW.opened_by, NEW.open_key, NEW.kind)
     IS DISTINCT FROM (OLD.id, OLD.session_no, OLD.bill_id, OLD.business_date, OLD.opened_at, OLD.opened_by, OLD.open_key, OLD.kind) THEN
    RAISE EXCEPTION '开台编号与开台信息不可修改' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'settled' AND NEW.status = 'open' AND NEW.closed_at IS NULL AND NEW.closed_by IS NULL
     AND (NEW.table_id, NEW.guests, NEW.guest_label, NEW.member_id) IS NOT DISTINCT FROM (OLD.table_id, OLD.guests, OLD.guest_label, OLD.member_id)
     AND current_setting('yuzu.reopen', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION '已结账或已撤台的开台不可修改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
