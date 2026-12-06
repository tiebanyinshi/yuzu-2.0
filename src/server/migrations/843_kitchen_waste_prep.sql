-- 8.4.3 后厨完善第二步（店主 2026-12-06，docs/KITCHEN_OVERVIEW.md 第 2.3–2.4 节）：损耗快记、备菜到期倒计时。
--   prep_items：备菜清单（切好的西瓜、开封的牛奶……每样能放多久），后台加、停用，不删；
--   prep_batches：做了一批（那一刻记下能放多久，后台以后改了不影响已经做的）；用完 / 倒掉只能记一次，其余不能改；
--   kitchen_waste：损耗记录（剩菜、变质、做坏掉了、客人退回、过期），只追加；当天记错的作废只记一次；
--   扣料：记菜品、原料的损耗时往扣料事件 stock_usage_events 追加 kind = 'waste' 的行（带 waste_id），每分钟的扣料任务照旧合成耗用单
--   （店主 2026-12-06：损耗不走负责人确认，所以不开报损单）。不另存「现在怎样」，都从记录现算（不冗余）。
-- 扣料事件与批次的种类在当时的表达式上追加 'waste'；新约束先 NOT VALID，844 再单独 VALIDATE。
-- 风险已知：新建三张表；扣料事件加一列（可空）、两列去掉非空（只有损耗记原料的行为空）、换两条 CHECK、保护触发器加一列。
-- 回滚：docs/rollback/844_kitchen_waste_prep_validate.down.sql、docs/rollback/843_kitchen_waste_prep.down.sql。

-- ───────────── 备菜 ─────────────

CREATE TABLE prep_items (
  id            bigserial PRIMARY KEY,
  store_id      bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  name          text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 16),
  shelf_minutes integer NOT NULL CHECK (shelf_minutes BETWEEN 5 AND 10080),
  sort_order    integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active        boolean NOT NULL DEFAULT true,
  created_by    bigint NOT NULL REFERENCES staff (id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX prep_items_active_name_uq ON prep_items (store_id, name) WHERE active;
CREATE INDEX prep_items_created_by_idx ON prep_items (created_by);
COMMENT ON TABLE prep_items IS '8.4.3 备菜清单：切好的水果、开封的奶、调好的酱这类做好以后只能放一段时间的；停用不删';
COMMENT ON COLUMN prep_items.shelf_minutes IS '做好以后能放多少分钟（5 分钟到 7 天）';

CREATE TABLE prep_batches (
  id            bigserial PRIMARY KEY,
  prep_item_id  bigint NOT NULL REFERENCES prep_items (id),
  client_key    uuid NOT NULL UNIQUE,
  shelf_minutes integer NOT NULL CHECK (shelf_minutes BETWEEN 5 AND 10080),
  made_by       bigint NOT NULL REFERENCES staff (id),
  made_at       timestamptz NOT NULL DEFAULT now(),
  closed_kind   text CHECK (closed_kind IN ('used', 'discarded')),
  closed_by     bigint REFERENCES staff (id),
  closed_at     timestamptz,
  close_key     uuid UNIQUE,
  CHECK ((closed_kind IS NULL AND closed_by IS NULL AND closed_at IS NULL AND close_key IS NULL)
      OR (closed_kind IS NOT NULL AND closed_by IS NOT NULL AND closed_at IS NOT NULL AND close_key IS NOT NULL))
);
CREATE INDEX prep_batches_open_idx ON prep_batches (prep_item_id, made_at) WHERE closed_at IS NULL;
CREATE INDEX prep_batches_item_idx ON prep_batches (prep_item_id, id DESC);
CREATE INDEX prep_batches_made_by_idx ON prep_batches (made_by);
CREATE INDEX prep_batches_closed_by_idx ON prep_batches (closed_by) WHERE closed_by IS NOT NULL;
COMMENT ON TABLE prep_batches IS '8.4.3 备菜的一批：做好的时间与当时能放多久；用完 / 倒掉只记一次，其余不能改、不能删';
COMMENT ON COLUMN prep_batches.shelf_minutes IS '做的那一刻这样备菜能放多少分钟（后台以后改了不影响这一批）';
COMMENT ON COLUMN prep_batches.closed_kind IS 'used 用完了 / discarded 倒掉了（同时记一条损耗）；还在用为空';
COMMENT ON COLUMN prep_batches.close_key IS '「用完 / 倒掉」那一次的操作编号：重发只记一次';

CREATE FUNCTION yuzu_prep_batch_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '备菜记录不能删除' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.closed_at IS NOT NULL
     OR (NEW.id, NEW.prep_item_id, NEW.client_key, NEW.shelf_minutes, NEW.made_by, NEW.made_at)
        IS DISTINCT FROM (OLD.id, OLD.prep_item_id, OLD.client_key, OLD.shelf_minutes, OLD.made_by, OLD.made_at) THEN
    RAISE EXCEPTION '备菜记录只能记一次用完或倒掉，别的不能改' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER prep_batches_guard BEFORE UPDATE OR DELETE ON prep_batches FOR EACH ROW EXECUTE FUNCTION yuzu_prep_batch_guard();

-- ───────────── 损耗 ─────────────

CREATE TABLE kitchen_waste (
  id            bigserial PRIMARY KEY,
  store_id      bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  client_key    uuid NOT NULL UNIQUE,
  reason        text NOT NULL CHECK (reason IN ('leftover', 'spoiled', 'dropped', 'returned', 'expired')),
  -- 记的是什么：菜品、原料、自助餐托盘、备菜的一批，四样只有一样
  item_id       bigint REFERENCES service_items (id),
  material_id   bigint REFERENCES materials (id),
  tray_id       bigint REFERENCES buffet_trays (id),
  prep_batch_id bigint REFERENCES prep_batches (id),
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  qty_milli     bigint NOT NULL CHECK (qty_milli > 0 AND qty_milli <= 1000000000),
  unit          text NOT NULL CHECK (char_length(unit) BETWEEN 1 AND 10),
  -- 原料从哪个仓扣（菜品按成本卡的仓，托盘、备菜不扣库存，为空）
  warehouse_id  bigint REFERENCES warehouses (id),
  staff_id      bigint NOT NULL REFERENCES staff (id),
  business_date date NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  voided_at     timestamptz,
  voided_by     bigint REFERENCES staff (id),
  void_reason   text CHECK (char_length(void_reason) BETWEEN 1 AND 100),
  CHECK (num_nonnulls(item_id, material_id, tray_id, prep_batch_id) = 1),
  CHECK ((voided_at IS NULL AND voided_by IS NULL AND void_reason IS NULL) OR (voided_at IS NOT NULL AND voided_by IS NOT NULL AND void_reason IS NOT NULL))
);
CREATE INDEX kitchen_waste_day_idx ON kitchen_waste (store_id, business_date, id DESC);
CREATE INDEX kitchen_waste_item_idx ON kitchen_waste (item_id) WHERE item_id IS NOT NULL;
CREATE INDEX kitchen_waste_material_idx ON kitchen_waste (material_id) WHERE material_id IS NOT NULL;
CREATE INDEX kitchen_waste_tray_idx ON kitchen_waste (tray_id) WHERE tray_id IS NOT NULL;
CREATE UNIQUE INDEX kitchen_waste_prep_batch_uq ON kitchen_waste (prep_batch_id) WHERE prep_batch_id IS NOT NULL;
CREATE INDEX kitchen_waste_warehouse_idx ON kitchen_waste (warehouse_id) WHERE warehouse_id IS NOT NULL;
CREATE INDEX kitchen_waste_staff_idx ON kitchen_waste (staff_id);
CREATE INDEX kitchen_waste_voided_by_idx ON kitchen_waste (voided_by) WHERE voided_by IS NOT NULL;
COMMENT ON TABLE kitchen_waste IS '8.4.3 厨房损耗：剩菜（含自助餐收档剩下的）、变质、做坏掉了、客人退回、过期；只追加，当天记错的作废一次（扣的料一起冲回）';
COMMENT ON COLUMN kitchen_waste.name IS '记的那一刻的名字（菜名、物料名、托盘名、备菜名）';
COMMENT ON COLUMN kitchen_waste.qty_milli IS '数量的千分之一：菜品、托盘、备菜按份，原料按库存单位';
COMMENT ON COLUMN kitchen_waste.unit IS '记的那一刻的单位（份、斤、瓶……）';

CREATE FUNCTION yuzu_kitchen_waste_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '损耗记录不能删除' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.voided_at IS NOT NULL
     OR (NEW.id, NEW.store_id, NEW.client_key, NEW.reason, NEW.item_id, NEW.material_id, NEW.tray_id, NEW.prep_batch_id, NEW.name, NEW.qty_milli,
         NEW.unit, NEW.warehouse_id, NEW.staff_id, NEW.business_date, NEW.created_at)
        IS DISTINCT FROM
        (OLD.id, OLD.store_id, OLD.client_key, OLD.reason, OLD.item_id, OLD.material_id, OLD.tray_id, OLD.prep_batch_id, OLD.name, OLD.qty_milli,
         OLD.unit, OLD.warehouse_id, OLD.staff_id, OLD.business_date, OLD.created_at) THEN
    RAISE EXCEPTION '损耗记录只能作废一次，别的不能改' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER kitchen_waste_guard BEFORE UPDATE OR DELETE ON kitchen_waste FOR EACH ROW EXECUTE FUNCTION yuzu_kitchen_waste_guard();

-- ───────────── 扣料：损耗也走自动扣料 ─────────────

ALTER TABLE stock_usage_events ADD COLUMN waste_id bigint REFERENCES kitchen_waste (id);
CREATE INDEX stock_usage_events_waste_idx ON stock_usage_events (waste_id) WHERE waste_id IS NOT NULL;
-- 同一条损耗、同一样物料同时只有一条没冲回的
CREATE UNIQUE INDEX stock_usage_events_waste_uq ON stock_usage_events (waste_id, material_id) WHERE kind = 'waste' AND sign = 1 AND reversed_at IS NULL;
COMMENT ON COLUMN stock_usage_events.waste_id IS '8.4.3 厨房损耗（kind = waste）记的是哪一条';

-- 损耗记原料时没有价目项目与用料（照旧记物料名、份数记 1）
ALTER TABLE stock_usage_events ALTER COLUMN item_id DROP NOT NULL;
ALTER TABLE stock_usage_events ALTER COLUMN recipe_id DROP NOT NULL;

-- 种类在当时的表达式上追加 waste（不照旧名单重建）
DO $$
DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conrelid = 'stock_usage_events'::regclass AND conname = 'stock_usage_events_kind_check';
  ALTER TABLE stock_usage_events DROP CONSTRAINT stock_usage_events_kind_check;
  EXECUTE format('ALTER TABLE stock_usage_events ADD CONSTRAINT stock_usage_events_kind_check CHECK ((%s) OR kind = %L) NOT VALID',
                 substring(def FROM '^CHECK \((.*)\)$'), 'waste');
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conrelid = 'stock_usage_batches'::regclass AND conname = 'stock_usage_batches_kind_check';
  ALTER TABLE stock_usage_batches DROP CONSTRAINT stock_usage_batches_kind_check;
  EXECUTE format('ALTER TABLE stock_usage_batches ADD CONSTRAINT stock_usage_batches_kind_check CHECK ((%s) OR kind = %L) NOT VALID',
                 substring(def FROM '^CHECK \((.*)\)$'), 'waste');
  -- 每一种的来源（128 的「结账单 / 出品单」）上追加：损耗要带 waste_id
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conrelid = 'stock_usage_events'::regclass AND conname = 'stock_usage_events_check';
  ALTER TABLE stock_usage_events DROP CONSTRAINT stock_usage_events_check;
  EXECUTE format('ALTER TABLE stock_usage_events ADD CONSTRAINT stock_usage_events_source_check CHECK ((%s) OR (kind = %L AND waste_id IS NOT NULL)) NOT VALID',
                 substring(def FROM '^CHECK \((.*)\)$'), 'waste');
END $$;
-- 只有损耗的行可以没有价目项目与用料
ALTER TABLE stock_usage_events ADD CONSTRAINT stock_usage_events_item_check CHECK (kind = 'waste' OR (item_id IS NOT NULL AND recipe_id IS NOT NULL)) NOT VALID;

-- 事件只增不改内容（128、197 的保护）：把 waste_id 也算进不能改的
CREATE OR REPLACE FUNCTION yuzu_stock_usage_event_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '扣料事件不能删除' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.kind, NEW.sign, NEW.checkout_id, NEW.kitchen_item_id, NEW.bill_line_id, NEW.reverses_id, NEW.item_id, NEW.item_name, NEW.quantity,
      NEW.recipe_id, NEW.material_id, NEW.warehouse_id, NEW.qty_milli, NEW.business_date, NEW.created_at, NEW.kitchen_part_id, NEW.waste_id)
     IS DISTINCT FROM
     (OLD.kind, OLD.sign, OLD.checkout_id, OLD.kitchen_item_id, OLD.bill_line_id, OLD.reverses_id, OLD.item_id, OLD.item_name, OLD.quantity,
      OLD.recipe_id, OLD.material_id, OLD.warehouse_id, OLD.qty_milli, OLD.business_date, OLD.created_at, OLD.kitchen_part_id, OLD.waste_id) THEN
    RAISE EXCEPTION '扣料事件的内容不能修改' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
