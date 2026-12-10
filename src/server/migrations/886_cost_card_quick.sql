-- 成本卡第三次开发（店主 2026-12-10「成本卡三次开发需求」，docs/COST_CARDS.md 第 11 节，PENDING_DECISIONS「成本卡系统」CC23–CC29）：
--   cost_cards.dept：建卡人建卡时岗位所在的部门（照当时记）；「各部门成本卡与对应部门账号权限绑定」：只管板块的人只看本部门建的卡
--     （与自己建的），「成本卡：全部」与没有岗位的账号不限部门。已有的卡按建卡人现在的岗位补上（没有岗位的留空）；
--   cost_cards.revises_id / revised_by / revised_at：历史记录里「修改」一张卡 = 原卡作废（原因记「修改」）、同一事务里建一张改好的卡
--     接替它（同一营业日、同一建卡人与部门、建单时刻照原卡），新卡记它接替的是哪张、谁改的、什么时候改的；一张卡只能被接替一次；
--   cost_card_quicks：快捷成本卡。建单时勾「设为快捷成本卡」，按「板块 + 部门 + 品名」记下这一张卡（原料与用量就是那张卡的明细），
--     下次建单直接点它带出全部原料；同一品名再设一次换成新的那张；移除是标记（名字空出来）；
--   「操作编号」与「确认作废」的业务类型在当时的约束上追加 cost_card_revise（修改卡）、cost_card_quick（移除快捷成本卡），先 NOT VALID，887 再校验。
-- 保护触发器 yuzu_cost_card_guard 换成新的一版：新加的四列与原来的列一样建好以后不能改。
-- 风险已知：cost_cards 加四列（可空）与外键、CHECK（先 NOT VALID）；补部门时临时停用保护触发器（同一事务，只写 dept 一列）；
--   新建一张表与它的保护触发器；改两条 CHECK 约束（只放宽）。不动权限。
-- 回滚：先 docs/rollback/887_cost_card_quick_validate.down.sql，再 docs/rollback/886_cost_card_quick.down.sql。

ALTER TABLE cost_cards
  ADD COLUMN dept       text,
  ADD COLUMN revises_id bigint,
  ADD COLUMN revised_by bigint,
  ADD COLUMN revised_at timestamptz;
ALTER TABLE cost_cards ADD CONSTRAINT cost_cards_dept_check CHECK (dept IS NULL OR char_length(dept) BETWEEN 1 AND 40) NOT VALID;
ALTER TABLE cost_cards ADD CONSTRAINT cost_cards_revises_id_fkey FOREIGN KEY (revises_id) REFERENCES cost_cards (id) NOT VALID;
ALTER TABLE cost_cards ADD CONSTRAINT cost_cards_revised_by_fkey FOREIGN KEY (revised_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE cost_cards ADD CONSTRAINT cost_cards_revised_check
  CHECK ((revises_id IS NULL AND revised_by IS NULL AND revised_at IS NULL) OR (revises_id IS NOT NULL AND revised_by IS NOT NULL AND revised_at IS NOT NULL)) NOT VALID;
-- 一张卡只能被接替一次（被接替的卡同一事务里作废了）
CREATE UNIQUE INDEX cost_cards_revises_uq ON cost_cards (revises_id) WHERE revises_id IS NOT NULL;
CREATE INDEX cost_cards_revised_by_idx ON cost_cards (revised_by) WHERE revised_by IS NOT NULL;
COMMENT ON COLUMN cost_cards.dept IS '建卡人建卡时岗位所在的部门（org_departments.key，照当时记；修改接替的卡照原卡）；空 = 建卡人没有岗位。只管板块的人只看本部门的卡';
COMMENT ON COLUMN cost_cards.revises_id IS '这张卡接替的原卡（历史记录里「修改」：原卡作废、原因记「修改」）；不是修改出来的为空';
COMMENT ON COLUMN cost_cards.revised_by IS '修改的人（建卡人照原卡记在 created_by）';
COMMENT ON COLUMN cost_cards.revised_at IS '修改的时刻（建单时刻照原卡记在 created_at）';

-- 已有的卡：按建卡人现在的岗位补部门（没有岗位的留空）
ALTER TABLE cost_cards DISABLE TRIGGER cost_cards_guard;
UPDATE cost_cards c SET dept = pc.department
FROM staff s JOIN position_catalog pc ON pc.key = s.position
WHERE s.id = c.created_by AND c.dept IS NULL;
ALTER TABLE cost_cards ENABLE TRIGGER cost_cards_guard;

CREATE OR REPLACE FUNCTION yuzu_cost_card_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '成本卡不能删除' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.voided_at IS NOT NULL OR OLD.issue_id IS NOT NULL
     OR (NEW.id, NEW.store_id, NEW.card_no, NEW.board, NEW.name, NEW.item_id, NEW.source_recipe_id, NEW.made_by_staff_id, NEW.made_by_name, NEW.note,
         NEW.business_date, NEW.base_total_cents, NEW.cost_incomplete, NEW.client_key, NEW.request_hash, NEW.created_by, NEW.created_at,
         NEW.dept, NEW.revises_id, NEW.revised_by, NEW.revised_at)
        IS DISTINCT FROM
        (OLD.id, OLD.store_id, OLD.card_no, OLD.board, OLD.name, OLD.item_id, OLD.source_recipe_id, OLD.made_by_staff_id, OLD.made_by_name, OLD.note,
         OLD.business_date, OLD.base_total_cents, OLD.cost_incomplete, OLD.client_key, OLD.request_hash, OLD.created_by, OLD.created_at,
         OLD.dept, OLD.revises_id, OLD.revised_by, OLD.revised_at) THEN
    RAISE EXCEPTION '成本卡只能出单一次或作废一次，别的不能改' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE cost_card_quicks (
  id         bigserial PRIMARY KEY,
  store_id   bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  board      text NOT NULL CHECK (board IN ('dining', 'ent', 'kangmei', 'daily')),
  dept       text CHECK (dept IS NULL OR char_length(dept) BETWEEN 1 AND 40),
  name       text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 30),
  card_id    bigint NOT NULL REFERENCES cost_cards (id),
  created_by bigint NOT NULL REFERENCES staff (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by bigint NOT NULL REFERENCES staff (id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  removed_by bigint REFERENCES staff (id),
  -- 移除那一次的操作编号：重发只移除一次，查回、确认作废走 ERP 那一套（cost_card_quick）
  remove_key uuid UNIQUE,
  CONSTRAINT cost_card_quicks_removed_check CHECK ((removed_at IS NULL AND removed_by IS NULL AND remove_key IS NULL)
      OR (removed_at IS NOT NULL AND removed_by IS NOT NULL AND remove_key IS NOT NULL))
);
-- 同一板块、同一部门在用的快捷成本卡不重名（再设一次换成新的那张卡）
CREATE UNIQUE INDEX cost_card_quicks_name_uq ON cost_card_quicks (store_id, board, coalesce(dept, ''), btrim(name)) WHERE removed_at IS NULL;
CREATE INDEX cost_card_quicks_card_idx ON cost_card_quicks (card_id);
CREATE INDEX cost_card_quicks_created_by_idx ON cost_card_quicks (created_by);
CREATE INDEX cost_card_quicks_updated_by_idx ON cost_card_quicks (updated_by);
CREATE INDEX cost_card_quicks_removed_by_idx ON cost_card_quicks (removed_by) WHERE removed_by IS NOT NULL;
COMMENT ON TABLE cost_card_quicks IS '快捷成本卡（2026-12-10）：建单时设的常用菜品 / 项目，按板块 + 部门 + 品名记一张卡，下次建单点它带出全部原料与用量；再设一次换成新卡，移除是标记';
COMMENT ON COLUMN cost_card_quicks.card_id IS '带出原料与用量的那张卡（cost_card_item_lines 只追加，卡删了、改了照旧能带）';
COMMENT ON COLUMN cost_card_quicks.dept IS '部门（照那张卡的 cost_cards.dept）；只管板块的人只看本部门的快捷成本卡';

-- 板块、部门、品名、谁设的建好不改；只换卡（再设一次）或移除一次，移除了的不再改
CREATE FUNCTION yuzu_cost_card_quick_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '快捷成本卡不能真删，只能移除' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.removed_at IS NOT NULL
     OR (NEW.id, NEW.store_id, NEW.board, NEW.dept, NEW.name, NEW.created_by, NEW.created_at)
        IS DISTINCT FROM (OLD.id, OLD.store_id, OLD.board, OLD.dept, OLD.name, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '快捷成本卡只能换卡或移除一次' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER cost_card_quicks_guard BEFORE UPDATE OR DELETE ON cost_card_quicks FOR EACH ROW EXECUTE FUNCTION yuzu_cost_card_quick_guard();

-- 「操作编号」与「确认作废」的业务类型：在当时的约束表达式上追加（同 883）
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
    IF position('''cost_card_quick''' IN expression) = 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''cost_card_revise'', ''cost_card_quick'')) NOT VALID', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
