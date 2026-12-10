-- 成本卡系统按店主的样稿重做（店主 2026-12-09「完全按照我这边的 demo 进行开发」，docs/COST_CARDS.md 第 10 节，PENDING_DECISIONS「成本卡系统」CC15–CC22）。
--   cost_items：成本卡自己的原料表（不再用 ERP 物料）：四个板块各一份，外联部（填单换价）新增、删除、改采购价；
--     名称、板块、计量单位、采购单位、每采购单位含量建好后不改，只改采购价；删除是标记（引用它的卡照旧能看）；
--   cost_item_prices：换价流水（原价 → 现价），只追加；「价格浮动」页的曲线与明细按它画；
--   cost_card_item_lines：新卡的原料行：原料、用量（克 / 毫升 / 件的千分之一）、建单时的采购价与小计，只追加；
--     卡的「成本合计」按原料现在的采购价重算（改价后自动更新），建单时的合计照旧记在 cost_cards.base_total_cents；
--   cost_card_issue_cards：一次出单里有哪几张卡、出单时每张卡按现价的成本，只追加（样稿里出过单的卡还能再出，出单号各算各的）；
--   cost_card_sends：成本卡、出单表转交给谁（邮箱 / 微信）的记录，只追加；卡上的「已发送」按它显示。
-- 卡的删除照旧是作废（cost_cards.voided_at，原因记「删除」）；新卡不再回写 cost_cards.issue_id（出单记在 cost_card_issue_cards），
--   所以出过单的新卡也能删除（样稿如此）；迁移 880 那一版出过单的旧卡照旧不能删除。
-- 「操作编号」与「确认作废」的业务类型在当时的约束上追加 cost_item、cost_item_price、cost_item_delete、cost_card_send（不照旧名单重建）；约束先 NOT VALID，884 再校验。
-- 权限：「成本卡：建卡」（costcard.create）拆成四个板块各一项（costcard.dining / ent / kangmei / daily），外联部另有「成本卡：填单换价」（costcard.price）；
--   岗位建议权限、后台岗位权限（settings.role_permissions / position_permissions）、个人微调（staff.permission_adjust）里的 costcard.create 一起换：
--   餐饮部、出品部的岗位换成餐饮板块，娱乐部换成娱乐板块，康美部换成康美板块，别的岗位与按角色的调整换成四个板块（原来就能建所有板块的卡）；
--   原来「去掉」了建卡的，四个板块都去掉（宁少不多）。餐饮部、出品部负责人的「成本卡：全部」去掉（店主 2026-12-09「各个部门负责各个部门的成本卡」，
--   全部留给总经办）。外联部负责人与员工、总经办加「成本卡：填单换价」。门店删掉了的岗位不加；每个岗位记一条配置日志（只追加）。
-- 风险已知：新建五张表、两个保护触发器；改两条 CHECK 约束（只放宽）；岗位建议权限与两份权限调整按上面的对应关系换名，不多给。
-- 回滚：先 docs/rollback/884_cost_card_items_validate.down.sql，再 docs/rollback/883_cost_card_items.down.sql。

CREATE TABLE cost_items (
  id               bigserial PRIMARY KEY,
  store_id         bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  board            text NOT NULL CHECK (board IN ('dining', 'ent', 'kangmei', 'daily')),
  name             text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 20),
  -- 计量单位：g 克 / ml 毫升 / pc 按件（件的称呼记在 pc_label：条、个、片、双……）
  unit             text NOT NULL CHECK (unit IN ('g', 'ml', 'pc')),
  pack             text NOT NULL CHECK (char_length(btrim(pack)) BETWEEN 1 AND 6),
  size_milli       bigint NOT NULL CHECK (size_milli BETWEEN 1 AND 1000000000),
  pc_label         text NOT NULL DEFAULT '' CHECK (char_length(pc_label) <= 4),
  price_cents      bigint NOT NULL CHECK (price_cents BETWEEN 0 AND 100000000),
  price_changed_at timestamptz NOT NULL DEFAULT now(),
  client_key       uuid NOT NULL UNIQUE,
  request_hash     text NOT NULL,
  created_by       bigint NOT NULL REFERENCES staff (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz,
  deleted_by       bigint REFERENCES staff (id),
  -- 删除那一次的操作编号：重发只删一次，查回、确认作废走 ERP 那一套（cost_item_delete）
  delete_key       uuid UNIQUE,
  CONSTRAINT cost_items_pc_unit_check CHECK (unit <> 'pc' OR char_length(btrim(pc_label)) BETWEEN 1 AND 4),
  CONSTRAINT cost_items_deleted_check CHECK ((deleted_at IS NULL AND deleted_by IS NULL AND delete_key IS NULL)
      OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND delete_key IS NOT NULL))
);
-- 同一个板块里在用的原料不重名
CREATE UNIQUE INDEX cost_items_name_uq ON cost_items (store_id, board, btrim(name)) WHERE deleted_at IS NULL;
CREATE INDEX cost_items_board_idx ON cost_items (store_id, board, id);
CREATE INDEX cost_items_created_by_idx ON cost_items (created_by);
CREATE INDEX cost_items_deleted_by_idx ON cost_items (deleted_by) WHERE deleted_by IS NOT NULL;
COMMENT ON TABLE cost_items IS '成本卡系统（2026-12-09 按店主样稿重做）的原料：四个板块各一份，外联部新增、删除、改采购价；建好后只改采购价，删除是标记';
COMMENT ON COLUMN cost_items.size_milli IS '每采购单位含量（克 / 毫升 / 件）的千分之一，如一斤 500 克记 500000';
COMMENT ON COLUMN cost_items.price_cents IS '现在的采购价（分 / 采购单位）；改价同时追加一条 cost_item_prices';
COMMENT ON COLUMN cost_items.price_changed_at IS '最近一次改价的时刻（没改过的是新增的时刻）';

CREATE TABLE cost_item_prices (
  id           bigserial PRIMARY KEY,
  item_id      bigint NOT NULL REFERENCES cost_items (id),
  from_cents   bigint NOT NULL CHECK (from_cents BETWEEN 0 AND 100000000),
  to_cents     bigint NOT NULL CHECK (to_cents BETWEEN 0 AND 100000000),
  client_key   uuid NOT NULL UNIQUE,
  request_hash text NOT NULL,
  changed_by   bigint NOT NULL REFERENCES staff (id),
  changed_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cost_item_prices_changed_check CHECK (from_cents <> to_cents)
);
CREATE INDEX cost_item_prices_item_idx ON cost_item_prices (item_id, changed_at, id);
CREATE INDEX cost_item_prices_changed_by_idx ON cost_item_prices (changed_by);
COMMENT ON TABLE cost_item_prices IS '成本卡原料的换价流水（原价 → 现价），只追加；「价格浮动」的曲线与明细按它画';
COMMENT ON COLUMN cost_item_prices.from_cents IS '改价前的采购价（分 / 采购单位）';
COMMENT ON COLUMN cost_item_prices.to_cents IS '改价后的采购价（分 / 采购单位）';

CREATE TABLE cost_card_item_lines (
  id          bigserial PRIMARY KEY,
  card_id     bigint NOT NULL REFERENCES cost_cards (id),
  item_id     bigint NOT NULL REFERENCES cost_items (id),
  qty_milli   bigint NOT NULL CHECK (qty_milli BETWEEN 0 AND 100000000),
  price_cents bigint NOT NULL CHECK (price_cents BETWEEN 0 AND 100000000),
  line_cents  bigint NOT NULL CHECK (line_cents >= 0),
  UNIQUE (card_id, item_id)
);
CREATE INDEX cost_card_item_lines_item_idx ON cost_card_item_lines (item_id);
COMMENT ON TABLE cost_card_item_lines IS '成本卡（2026-12-09 起建的）的原料行：用量与建单时的采购价、小计；只追加；卡的现价合计按原料现在的采购价重算';
COMMENT ON COLUMN cost_card_item_lines.qty_milli IS '用量：克 / 毫升 / 件的千分之一';
COMMENT ON COLUMN cost_card_item_lines.price_cents IS '建单时的采购价（分 / 采购单位）';
COMMENT ON COLUMN cost_card_item_lines.line_cents IS '建单时这一行的成本（分）= 用量 × 采购价 ÷ 每采购单位含量，四舍五入';

CREATE TABLE cost_card_issue_cards (
  issue_id   bigint NOT NULL REFERENCES cost_card_issues (id),
  card_id    bigint NOT NULL REFERENCES cost_cards (id),
  cents      bigint NOT NULL CHECK (cents >= 0),
  line_count integer NOT NULL CHECK (line_count BETWEEN 0 AND 200),
  PRIMARY KEY (issue_id, card_id)
);
CREATE INDEX cost_card_issue_cards_card_idx ON cost_card_issue_cards (card_id);
COMMENT ON TABLE cost_card_issue_cards IS '一次出单（cost_card_issues）里的成本卡与出单时每张卡按现价的成本；只追加';
COMMENT ON COLUMN cost_card_issue_cards.cents IS '出单时这张卡的成本合计（分，按当时原料的采购价）';

CREATE TABLE cost_card_sends (
  id           bigserial PRIMARY KEY,
  store_id     bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  card_id      bigint REFERENCES cost_cards (id),
  issue_id     bigint REFERENCES cost_card_issues (id),
  channel      text NOT NULL CHECK (channel IN ('mail', 'wx')),
  recipient    text NOT NULL CHECK (char_length(btrim(recipient)) BETWEEN 1 AND 40),
  client_key   uuid NOT NULL UNIQUE,
  request_hash text NOT NULL,
  sent_by      bigint NOT NULL REFERENCES staff (id),
  sent_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cost_card_sends_target_check CHECK ((card_id IS NULL) <> (issue_id IS NULL))
);
CREATE INDEX cost_card_sends_card_idx ON cost_card_sends (card_id, id) WHERE card_id IS NOT NULL;
CREATE INDEX cost_card_sends_issue_idx ON cost_card_sends (issue_id) WHERE issue_id IS NOT NULL;
CREATE INDEX cost_card_sends_sent_by_idx ON cost_card_sends (sent_by);
COMMENT ON TABLE cost_card_sends IS '成本卡、出单表转交的记录（发到邮箱 / 转发到微信，收件人照填的记）；只追加';

CREATE TRIGGER cost_item_prices_immutable BEFORE UPDATE OR DELETE ON cost_item_prices FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
CREATE TRIGGER cost_card_item_lines_immutable BEFORE UPDATE OR DELETE ON cost_card_item_lines FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
CREATE TRIGGER cost_card_issue_cards_immutable BEFORE UPDATE OR DELETE ON cost_card_issue_cards FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
CREATE TRIGGER cost_card_sends_immutable BEFORE UPDATE OR DELETE ON cost_card_sends FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();

-- 原料只改采购价（与改价时刻），或删除一次；删除了的不再改
CREATE FUNCTION yuzu_cost_item_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '成本卡原料不能真删，只能标记删除' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.deleted_at IS NOT NULL
     OR (NEW.id, NEW.store_id, NEW.board, NEW.name, NEW.unit, NEW.pack, NEW.size_milli, NEW.pc_label, NEW.client_key, NEW.request_hash, NEW.created_by, NEW.created_at)
        IS DISTINCT FROM
        (OLD.id, OLD.store_id, OLD.board, OLD.name, OLD.unit, OLD.pack, OLD.size_milli, OLD.pc_label, OLD.client_key, OLD.request_hash, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '成本卡原料只能改采购价或删除一次' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER cost_items_guard BEFORE UPDATE OR DELETE ON cost_items FOR EACH ROW EXECUTE FUNCTION yuzu_cost_item_guard();

-- 「操作编号」与「确认作废」的业务类型：在当时的约束表达式上追加（同 880）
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
    IF position('''cost_item''' IN expression) = 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''cost_item'', ''cost_item_price'', ''cost_item_delete'', ''cost_card_send'')) NOT VALID', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;

-- ───────────── 权限：costcard.create 拆成四个板块；外联部加「填单换价」 ─────────────
-- 一个岗位（或按角色的调整）原来的「建卡」换成哪几个板块：餐饮部、出品部 → 餐饮；娱乐部 → 娱乐；康美部 → 康美；别的 → 四个板块
CREATE FUNCTION pg_temp.yuzu_costcard_boards(scope text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE split_part(coalesce(scope, ''), '.', 1)
    WHEN 'dining' THEN ARRAY['costcard.dining']
    WHEN 'kitchen' THEN ARRAY['costcard.dining']
    WHEN 'ent' THEN ARRAY['costcard.ent']
    WHEN 'kangmei' THEN ARRAY['costcard.kangmei']
    ELSE ARRAY['costcard.dining', 'costcard.ent', 'costcard.kangmei', 'costcard.daily']
  END
$$;
-- 一份增减（{add, remove}）：去掉 costcard.create；原来去掉了的，四个板块都去掉（宁少不多），并从「加」里拿掉；原来加了的，加上这个岗位对应的板块
CREATE FUNCTION pg_temp.yuzu_costcard_adjust(cfg jsonb, scope text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE a jsonb; r jsonb; had_a boolean; had_r boolean; p text;
BEGIN
  IF cfg IS NULL OR jsonb_typeof(cfg) <> 'object' THEN RETURN cfg; END IF;
  a := CASE WHEN jsonb_typeof(cfg -> 'add') = 'array' THEN cfg -> 'add' END;
  r := CASE WHEN jsonb_typeof(cfg -> 'remove') = 'array' THEN cfg -> 'remove' END;
  had_a := coalesce(a ? 'costcard.create', false);
  had_r := coalesce(r ? 'costcard.create', false);
  IF NOT had_a AND NOT had_r THEN RETURN cfg; END IF;
  IF a IS NOT NULL THEN a := a - 'costcard.create'; END IF;
  IF r IS NOT NULL THEN r := r - 'costcard.create'; END IF;
  IF had_r THEN
    FOREACH p IN ARRAY ARRAY['costcard.dining', 'costcard.ent', 'costcard.kangmei', 'costcard.daily'] LOOP
      IF NOT r ? p THEN r := r || to_jsonb(p); END IF;
      IF a IS NOT NULL THEN a := a - p; END IF;
    END LOOP;
  ELSE
    FOREACH p IN ARRAY pg_temp.yuzu_costcard_boards(scope) LOOP
      IF NOT a ? p THEN a := a || to_jsonb(p); END IF;
    END LOOP;
  END IF;
  IF a IS NOT NULL THEN cfg := jsonb_set(cfg, '{add}', a); END IF;
  IF r IS NOT NULL THEN cfg := jsonb_set(cfg, '{remove}', r); END IF;
  RETURN cfg;
END $$;

-- 后台「岗位权限」：新岗位那一份按岗位定板块，旧的按角色那一份换成四个板块
UPDATE settings s SET value = (SELECT jsonb_object_agg(e.k, pg_temp.yuzu_costcard_adjust(e.v, CASE WHEN s.key = 'position_permissions' THEN e.k END)) FROM jsonb_each(s.value) AS e(k, v))
WHERE s.key IN ('role_permissions', 'position_permissions') AND jsonb_typeof(s.value) = 'object' AND s.value <> '{}'::jsonb AND s.value::text LIKE '%"costcard.create"%';
-- 员工档案里的个人微调：按这位员工的岗位定板块
UPDATE staff SET permission_adjust = pg_temp.yuzu_costcard_adjust(permission_adjust, position) WHERE permission_adjust::text LIKE '%"costcard.create"%';

-- 岗位的建议权限（「分部门岗位职权配置」）：有 costcard.create 的岗位换成对应的板块；餐饮部、出品部负责人去掉「成本卡：全部」；每个岗位记一条配置日志
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', s.position_key,
       jsonb_build_object('added', to_jsonb(pg_temp.yuzu_costcard_boards(s.position_key)),
                          'removed', to_jsonb(array_agg(s.permission ORDER BY s.permission)),
                          'note', '成本卡按店主样稿重做：「建卡」拆成四个板块，各部门只管自己板块的成本卡（迁移 883）')
FROM position_suggestions s
WHERE s.permission = 'costcard.create'
   OR (s.permission = 'costcard.all' AND s.position_key IN ('dining.lead', 'kitchen.lead'))
GROUP BY s.position_key ORDER BY s.position_key;
INSERT INTO position_suggestions (position_key, permission)
SELECT s.position_key, b.permission FROM position_suggestions s CROSS JOIN LATERAL unnest(pg_temp.yuzu_costcard_boards(s.position_key)) AS b (permission)
WHERE s.permission = 'costcard.create'
ON CONFLICT DO NOTHING;
DELETE FROM position_suggestions
WHERE permission = 'costcard.create' OR (permission = 'costcard.all' AND position_key IN ('dining.lead', 'kitchen.lead'));

-- 外联部：填单换价（店主 2026-12-09「外联部能看到的板块就是 demo 里面的供应链你可以看到的板块」）；总经办（样稿里的管理者）也能填单换价
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', key, '{"added": ["costcard.price"], "removed": [], "note": "成本卡按店主样稿重做：外联部与总经办填单换价、看价格浮动（迁移 883）"}'::jsonb
FROM position_catalog WHERE key IN ('gmo', 'outreach.lead', 'outreach.staff') ORDER BY key;
INSERT INTO position_suggestions (position_key, permission)
SELECT key, 'costcard.price' FROM position_catalog WHERE key IN ('gmo', 'outreach.lead', 'outreach.staff')
ON CONFLICT DO NOTHING;

DROP FUNCTION pg_temp.yuzu_costcard_adjust(jsonb, text);
DROP FUNCTION pg_temp.yuzu_costcard_boards(text);
