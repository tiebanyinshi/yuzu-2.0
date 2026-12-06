-- 成本卡系统第一批（店主 2026-12-06，docs/COST_CARDS.md，PENDING_DECISIONS「成本卡系统」CC1–CC10）。
--   cost_cards：业务部门建的成本卡（餐饮 / 娱乐 / 康美 / 每日用品），可挂价目项目也可不挂（客房日耗包、茶歇）；
--     记建单时的成本合计（快照）；之后只能出单一次或作废一次，别的不能改；
--   cost_card_lines：卡上的原料与用量，带建单时的单价与每行金额（快照），只追加；
--   cost_card_issues：一键出单（出单号 RCyyyymmdd-NNNN），记出单时的张数与成本合计；只记成本、不扣库存（CC2），只追加。
-- 「操作编号」与「确认作废」的业务类型在当时的约束上追加 cost_card、cost_card_issue、cost_card_void（不照旧名单重建）；约束先 NOT VALID，881 再校验。
-- 岗位权限：餐饮部、出品部、娱乐部、康美部的负责人与员工加「成本卡：建卡」，总经办与餐饮部、出品部负责人再加「成本卡：全部」（CC6）；
--   门店删掉了的岗位不加，每个岗位记一条配置日志（只追加）。
-- 风险已知：新建三张表、两个保护触发器；改两条 CHECK 约束（只放宽）；岗位建议权限只追加。
-- 回滚：先 docs/rollback/881_cost_cards_validate.down.sql，再 docs/rollback/880_cost_cards.down.sql。

CREATE TABLE cost_card_issues (
  id            bigserial PRIMARY KEY,
  store_id      bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  issue_no      text NOT NULL UNIQUE,
  business_date date NOT NULL,
  card_count    integer NOT NULL CHECK (card_count BETWEEN 1 AND 200),
  total_cents   bigint NOT NULL CHECK (total_cents >= 0),
  client_key    uuid NOT NULL UNIQUE,
  request_hash  text NOT NULL,
  issued_by     bigint NOT NULL REFERENCES staff (id),
  issued_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cost_card_issues_day_idx ON cost_card_issues (store_id, business_date, id DESC);
CREATE INDEX cost_card_issues_issued_by_idx ON cost_card_issues (issued_by);
COMMENT ON TABLE cost_card_issues IS '成本卡系统（2026-12-06）一键出单：勾选的成本卡一起出，出单号 RCyyyymmdd-NNNN；只记成本、不扣库存（CC2）；只追加';
COMMENT ON COLUMN cost_card_issues.total_cents IS '出单时这几张卡的成本合计（分，按各卡建单时的快照）';

CREATE TABLE cost_cards (
  id               bigserial PRIMARY KEY,
  store_id         bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  card_no          text NOT NULL UNIQUE,
  board            text NOT NULL CHECK (board IN ('dining', 'ent', 'kangmei', 'daily')),
  name             text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 30),
  -- 挂的价目项目（可不挂）与从哪份配方带入的（可空）
  item_id          bigint REFERENCES service_items (id),
  source_recipe_id bigint REFERENCES item_recipes (id),
  -- 做的人：选部门再点名字（厨师、技师）；可空，名字照当时记
  made_by_staff_id bigint REFERENCES staff (id),
  made_by_name     text NOT NULL DEFAULT '' CHECK (char_length(made_by_name) <= 40),
  note             text NOT NULL DEFAULT '' CHECK (char_length(note) <= 100),
  business_date    date NOT NULL,
  base_total_cents bigint NOT NULL CHECK (base_total_cents >= 0),
  cost_incomplete  boolean NOT NULL DEFAULT false,
  client_key       uuid NOT NULL UNIQUE,
  request_hash     text NOT NULL,
  created_by       bigint NOT NULL REFERENCES staff (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  issue_id         bigint REFERENCES cost_card_issues (id),
  voided_at        timestamptz,
  voided_by        bigint REFERENCES staff (id),
  void_reason      text CHECK (char_length(void_reason) BETWEEN 1 AND 100),
  -- 作废那一次的操作编号：重发只作废一次，查回、确认作废走 ERP 那一套（cost_card_void）
  void_key         uuid UNIQUE,
  CHECK ((voided_at IS NULL AND voided_by IS NULL AND void_reason IS NULL AND void_key IS NULL)
      OR (voided_at IS NOT NULL AND voided_by IS NOT NULL AND void_reason IS NOT NULL AND void_key IS NOT NULL)),
  CHECK (issue_id IS NULL OR voided_at IS NULL)
);
CREATE INDEX cost_cards_day_idx ON cost_cards (store_id, business_date, id DESC);
CREATE INDEX cost_cards_item_idx ON cost_cards (item_id) WHERE item_id IS NOT NULL;
CREATE INDEX cost_cards_source_recipe_idx ON cost_cards (source_recipe_id) WHERE source_recipe_id IS NOT NULL;
CREATE INDEX cost_cards_made_by_idx ON cost_cards (made_by_staff_id) WHERE made_by_staff_id IS NOT NULL;
CREATE INDEX cost_cards_created_by_idx ON cost_cards (created_by);
CREATE INDEX cost_cards_issue_idx ON cost_cards (issue_id) WHERE issue_id IS NOT NULL;
CREATE INDEX cost_cards_voided_by_idx ON cost_cards (voided_by) WHERE voided_by IS NOT NULL;
COMMENT ON TABLE cost_cards IS '成本卡系统（2026-12-06）成本卡：业务部门从原料货架（ERP 物料）建的卡，可挂价目项目也可不挂；存建单时的成本快照；只能出单一次或作废一次';
COMMENT ON COLUMN cost_cards.board IS '板块：dining 餐饮 / ent 娱乐 / kangmei 康美 / daily 每日用品（CC5）';
COMMENT ON COLUMN cost_cards.base_total_cents IS '建单时的成本合计（分）= Σ 各行金额；原料以后改价不改它（第二批另算现价）';
COMMENT ON COLUMN cost_cards.cost_incomplete IS '建单时有原料还没有成本（没入库过也没有参考价），合计偏低';

CREATE TABLE cost_card_lines (
  id            bigserial PRIMARY KEY,
  card_id       bigint NOT NULL REFERENCES cost_cards (id),
  material_id   bigint NOT NULL REFERENCES materials (id),
  material_name text NOT NULL CHECK (char_length(material_name) BETWEEN 1 AND 40),
  unit          text NOT NULL CHECK (char_length(unit) BETWEEN 1 AND 8),
  qty_milli     bigint NOT NULL CHECK (qty_milli > 0 AND qty_milli <= 1000000000),
  loss_bp       integer NOT NULL DEFAULT 0 CHECK (loss_bp BETWEEN 0 AND 5000),
  unit_cost_e4  bigint NOT NULL CHECK (unit_cost_e4 >= 0),
  cost_known    boolean NOT NULL,
  line_cents    bigint NOT NULL CHECK (line_cents >= 0),
  UNIQUE (card_id, material_id)
);
CREATE INDEX cost_card_lines_material_idx ON cost_card_lines (material_id);
COMMENT ON TABLE cost_card_lines IS '成本卡系统（2026-12-06）成本卡的原料行：用量（库存单位的千分之一）、损耗（万分比）、建单时的单价与金额；只追加';
COMMENT ON COLUMN cost_card_lines.unit_cost_e4 IS '建单时的单价：每库存单位 1/10000 分（ERP 移动平均成本，没入库过的按参考价起算，CC1）';
COMMENT ON COLUMN cost_card_lines.line_cents IS '这一行的成本（分）= 用量 ×（1 + 损耗）× 单价，四舍五入';

CREATE TRIGGER cost_card_lines_immutable BEFORE UPDATE OR DELETE ON cost_card_lines FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
CREATE TRIGGER cost_card_issues_immutable BEFORE UPDATE OR DELETE ON cost_card_issues FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();

CREATE FUNCTION yuzu_cost_card_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '成本卡不能删除' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.voided_at IS NOT NULL OR OLD.issue_id IS NOT NULL
     OR (NEW.id, NEW.store_id, NEW.card_no, NEW.board, NEW.name, NEW.item_id, NEW.source_recipe_id, NEW.made_by_staff_id, NEW.made_by_name, NEW.note,
         NEW.business_date, NEW.base_total_cents, NEW.cost_incomplete, NEW.client_key, NEW.request_hash, NEW.created_by, NEW.created_at)
        IS DISTINCT FROM
        (OLD.id, OLD.store_id, OLD.card_no, OLD.board, OLD.name, OLD.item_id, OLD.source_recipe_id, OLD.made_by_staff_id, OLD.made_by_name, OLD.note,
         OLD.business_date, OLD.base_total_cents, OLD.cost_incomplete, OLD.client_key, OLD.request_hash, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '成本卡只能出单一次或作废一次，别的不能改' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER cost_cards_guard BEFORE UPDATE OR DELETE ON cost_cards FOR EACH ROW EXECUTE FUNCTION yuzu_cost_card_guard();

-- 「操作编号」与「确认作废」的业务类型：在当时的约束表达式上追加（同 857）
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression
      FROM pg_constraint
     WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NULL THEN
      RAISE EXCEPTION '找不到 %.%_op_type_check 约束', t, t;
    END IF;
    IF position('''cost_card''' IN expression) = 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''cost_card'', ''cost_card_issue'', ''cost_card_void'')) NOT VALID', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;

-- 岗位建议权限（CC6，店主 2026-12-06「默认就给三个部门的员工岗位」；出品部的厨师归餐饮板块，一并给）
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', key, '{"added": ["costcard.create"], "removed": [], "note": "成本卡系统第一批：业务部门建成本卡（迁移 880）"}'::jsonb
FROM position_catalog WHERE key IN ('dining.lead', 'dining.staff', 'kitchen.lead', 'kitchen.staff', 'ent.lead', 'ent.staff', 'kangmei.lead', 'kangmei.staff') ORDER BY key;
INSERT INTO position_suggestions (position_key, permission)
SELECT key, 'costcard.create' FROM position_catalog
WHERE key IN ('dining.lead', 'dining.staff', 'kitchen.lead', 'kitchen.staff', 'ent.lead', 'ent.staff', 'kangmei.lead', 'kangmei.staff')
ON CONFLICT DO NOTHING;
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', key, '{"added": ["costcard.create", "costcard.all"], "removed": [], "note": "成本卡系统第一批：管理者看全部成本卡（迁移 880）"}'::jsonb
FROM position_catalog WHERE key IN ('gmo', 'dining.lead', 'kitchen.lead') ORDER BY key;
INSERT INTO position_suggestions (position_key, permission)
SELECT c.key, p.permission FROM position_catalog c CROSS JOIN unnest(ARRAY['costcard.create', 'costcard.all']) AS p (permission)
WHERE c.key IN ('gmo', 'dining.lead', 'kitchen.lead')
ON CONFLICT DO NOTHING;
