-- 部门按位置盘点（店主 2026-12-25 放行，docs/DEPT_ASSETS.md 第 5.1 节）：
--   ① stock_counts：一次盘点。一个小仓同时只有一次没提交的，中途退出、换人、换设备都接着它盘；
--   ② stock_count_spots：盘到哪一处——谁领了、谁点的「盘完」。没点过盘完的位置不算盘过；
--   ③ stock_count_entries：某一处某样东西点出来多少，连同当时的账面数与最后一条流水：之后有收发就要重数这一样；
--   ④ stock_count_results：提交那一刻每样东西的结果（一致 / 有差异 / 补进来 / 这次没盘到）与生成的单据（只追加）。
--      有差异的照旧生成盘点单、账上没有的照旧生成初始库存单，库存只由那些单据改；
--   ⑤ 操作编号加一类：stock_count（在当时的约束上追加，不照旧名单重建）。
-- 外键、CHECK 先 NOT VALID，1109 再 VALIDATE；外键各建索引。
-- 风险已知：只加表、放宽两张表的操作类型约束，不改任何已有数据。
-- 回滚：先 docs/rollback/1109_dept_counts_validate.down.sql，再 docs/rollback/1108_dept_counts.down.sql。

-- ───────────── ① 一次盘点 ─────────────
CREATE TABLE stock_counts (
  id             bigserial PRIMARY KEY,
  store_id       bigint NOT NULL DEFAULT yuzu_store(),
  count_no       text NOT NULL,
  warehouse_id   bigint NOT NULL,
  status         text NOT NULL DEFAULT 'open',
  started_by     bigint NOT NULL,
  started_at     timestamptz NOT NULL DEFAULT now(),
  submitted_by   bigint,
  submitted_at   timestamptz,
  submitted_on   date,
  cancelled_by   bigint,
  cancelled_at   timestamptz,
  cancel_reason  text NOT NULL DEFAULT ''
);
ALTER TABLE stock_counts ADD CONSTRAINT stock_counts_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE stock_counts ADD CONSTRAINT stock_counts_warehouse_id_fkey FOREIGN KEY (warehouse_id) REFERENCES warehouses (id) NOT VALID;
ALTER TABLE stock_counts ADD CONSTRAINT stock_counts_started_by_fkey FOREIGN KEY (started_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE stock_counts ADD CONSTRAINT stock_counts_submitted_by_fkey FOREIGN KEY (submitted_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE stock_counts ADD CONSTRAINT stock_counts_cancelled_by_fkey FOREIGN KEY (cancelled_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE stock_counts ADD CONSTRAINT stock_counts_status_check CHECK (status IN ('open', 'submitted', 'cancelled')) NOT VALID;
ALTER TABLE stock_counts ADD CONSTRAINT stock_counts_submitted_check
  CHECK ((status = 'submitted') = (submitted_at IS NOT NULL) AND (submitted_at IS NULL) = (submitted_by IS NULL) AND (submitted_at IS NULL) = (submitted_on IS NULL)) NOT VALID;
ALTER TABLE stock_counts ADD CONSTRAINT stock_counts_cancelled_check
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL) AND (cancelled_at IS NULL) = (cancelled_by IS NULL) AND char_length(cancel_reason) <= 200) NOT VALID;
CREATE UNIQUE INDEX stock_counts_count_no_uq ON stock_counts (count_no);
CREATE UNIQUE INDEX stock_counts_open_uq ON stock_counts (warehouse_id) WHERE status = 'open';
CREATE INDEX stock_counts_store_id_idx ON stock_counts (store_id, id);
CREATE INDEX stock_counts_warehouse_id_idx ON stock_counts (warehouse_id, id);
CREATE INDEX stock_counts_started_by_idx ON stock_counts (started_by);
CREATE INDEX stock_counts_submitted_by_idx ON stock_counts (submitted_by) WHERE submitted_by IS NOT NULL;
CREATE INDEX stock_counts_cancelled_by_idx ON stock_counts (cancelled_by) WHERE cancelled_by IS NOT NULL;
COMMENT ON TABLE stock_counts IS '部门小仓的一次盘点（docs/DEPT_ASSETS.md 第 5 节）：一个仓同时只有一次没提交的；没有金额列';
COMMENT ON COLUMN stock_counts.count_no IS '编号：PC + 日期 + 序号';
COMMENT ON COLUMN stock_counts.status IS 'open 正在盘 / submitted 已提交 / cancelled 不盘了';
COMMENT ON COLUMN stock_counts.submitted_on IS '提交那天（门店日期），也是生成的单据的日期；每月盘点进度按它算在哪个月';

-- ───────────── ② 盘到哪一处 ─────────────
CREATE TABLE stock_count_spots (
  id          bigserial PRIMARY KEY,
  count_id    bigint NOT NULL,
  place_id    bigint,
  claimed_by  bigint,
  claimed_at  timestamptz,
  done_by     bigint,
  done_at     timestamptz,
  version     integer NOT NULL DEFAULT 1
);
ALTER TABLE stock_count_spots ADD CONSTRAINT stock_count_spots_count_id_fkey FOREIGN KEY (count_id) REFERENCES stock_counts (id) NOT VALID;
ALTER TABLE stock_count_spots ADD CONSTRAINT stock_count_spots_place_id_fkey FOREIGN KEY (place_id) REFERENCES warehouse_places (id) NOT VALID;
ALTER TABLE stock_count_spots ADD CONSTRAINT stock_count_spots_claimed_by_fkey FOREIGN KEY (claimed_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE stock_count_spots ADD CONSTRAINT stock_count_spots_done_by_fkey FOREIGN KEY (done_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE stock_count_spots ADD CONSTRAINT stock_count_spots_pair_check
  CHECK ((claimed_by IS NULL) = (claimed_at IS NULL) AND (done_by IS NULL) = (done_at IS NULL)) NOT VALID;
CREATE UNIQUE INDEX stock_count_spots_place_uq ON stock_count_spots (count_id, coalesce(place_id, 0));
CREATE INDEX stock_count_spots_place_id_idx ON stock_count_spots (place_id) WHERE place_id IS NOT NULL;
CREATE INDEX stock_count_spots_claimed_by_idx ON stock_count_spots (claimed_by) WHERE claimed_by IS NOT NULL;
CREATE INDEX stock_count_spots_done_by_idx ON stock_count_spots (done_by) WHERE done_by IS NOT NULL;
COMMENT ON TABLE stock_count_spots IS '一次盘点里的一处：谁领了、谁点的盘完；还没人进去过的位置没有行，不算盘过';
COMMENT ON COLUMN stock_count_spots.place_id IS '哪个位置；空 = 没标位置的那些东西';
COMMENT ON COLUMN stock_count_spots.done_at IS '有人在这一处点了「盘完」的时间；空 = 没盘完';
COMMENT ON COLUMN stock_count_spots.version IS '领、存、盘完都加一：别的设备改过以后旧页面提交会被拒绝';

-- ───────────── ③ 点出来多少 ─────────────
CREATE TABLE stock_count_entries (
  id             bigserial PRIMARY KEY,
  count_id       bigint NOT NULL,
  place_id       bigint,
  material_id    bigint NOT NULL,
  counted_milli  bigint NOT NULL,
  how            text NOT NULL,
  book_milli     bigint NOT NULL,
  book_move_id   bigint,
  counted_by     bigint NOT NULL,
  counted_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE stock_count_entries ADD CONSTRAINT stock_count_entries_count_id_fkey FOREIGN KEY (count_id) REFERENCES stock_counts (id) NOT VALID;
ALTER TABLE stock_count_entries ADD CONSTRAINT stock_count_entries_place_id_fkey FOREIGN KEY (place_id) REFERENCES warehouse_places (id) NOT VALID;
ALTER TABLE stock_count_entries ADD CONSTRAINT stock_count_entries_material_id_fkey FOREIGN KEY (material_id) REFERENCES materials (id) NOT VALID;
ALTER TABLE stock_count_entries ADD CONSTRAINT stock_count_entries_book_move_id_fkey FOREIGN KEY (book_move_id) REFERENCES stock_moves (id) NOT VALID;
ALTER TABLE stock_count_entries ADD CONSTRAINT stock_count_entries_counted_by_fkey FOREIGN KEY (counted_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE stock_count_entries ADD CONSTRAINT stock_count_entries_qty_check CHECK (counted_milli >= 0 AND book_milli >= 0) NOT VALID;
ALTER TABLE stock_count_entries ADD CONSTRAINT stock_count_entries_how_check CHECK (how IN ('fill', 'match')) NOT VALID;
CREATE UNIQUE INDEX stock_count_entries_spot_uq ON stock_count_entries (count_id, coalesce(place_id, 0), material_id);
CREATE INDEX stock_count_entries_place_id_idx ON stock_count_entries (place_id) WHERE place_id IS NOT NULL;
CREATE INDEX stock_count_entries_material_id_idx ON stock_count_entries (material_id);
CREATE INDEX stock_count_entries_book_move_id_idx ON stock_count_entries (book_move_id) WHERE book_move_id IS NOT NULL;
CREATE INDEX stock_count_entries_counted_by_idx ON stock_count_entries (counted_by);
COMMENT ON TABLE stock_count_entries IS '一次盘点里，某一处某样东西点出来多少；提交前可以改，提交后的结果在 stock_count_results';
COMMENT ON COLUMN stock_count_entries.counted_milli IS '这一处实际有多少（库存单位，千分之一）';
COMMENT ON COLUMN stock_count_entries.how IS 'fill 填的数 / match 有人看着应有数点了「其余都对」';
COMMENT ON COLUMN stock_count_entries.book_milli IS '点数那一刻整个小仓的账面数';
COMMENT ON COLUMN stock_count_entries.book_move_id IS '点数那一刻的最后一条库存流水；和现在的不一样就是盘的途中有过收发，要重数';

-- ───────────── ④ 提交时的结果 ─────────────
CREATE TABLE stock_count_results (
  id             bigserial PRIMARY KEY,
  count_id       bigint NOT NULL,
  material_id    bigint NOT NULL,
  outcome        text NOT NULL,
  book_milli     bigint NOT NULL,
  counted_milli  bigint,
  doc_id         bigint,
  created_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE stock_count_results ADD CONSTRAINT stock_count_results_count_id_fkey FOREIGN KEY (count_id) REFERENCES stock_counts (id) NOT VALID;
ALTER TABLE stock_count_results ADD CONSTRAINT stock_count_results_material_id_fkey FOREIGN KEY (material_id) REFERENCES materials (id) NOT VALID;
ALTER TABLE stock_count_results ADD CONSTRAINT stock_count_results_doc_id_fkey FOREIGN KEY (doc_id) REFERENCES inv_docs (id) NOT VALID;
ALTER TABLE stock_count_results ADD CONSTRAINT stock_count_results_outcome_check CHECK (
  (outcome = 'same' AND counted_milli = book_milli AND doc_id IS NULL)
  OR (outcome = 'diff' AND counted_milli <> book_milli AND doc_id IS NOT NULL)
  OR (outcome = 'opening' AND counted_milli > 0 AND book_milli = 0 AND doc_id IS NOT NULL)
  OR (outcome = 'left' AND counted_milli IS NULL AND doc_id IS NULL)) NOT VALID;
CREATE UNIQUE INDEX stock_count_results_material_uq ON stock_count_results (count_id, material_id);
CREATE INDEX stock_count_results_material_id_idx ON stock_count_results (material_id);
CREATE INDEX stock_count_results_doc_id_idx ON stock_count_results (doc_id) WHERE doc_id IS NOT NULL;
CREATE TRIGGER stock_count_results_append_only BEFORE UPDATE OR DELETE ON stock_count_results
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE stock_count_results IS '盘点提交那一刻每样东西的结果（只追加）：盘过都对的也留一行，每月盘点进度按它算';
COMMENT ON COLUMN stock_count_results.outcome IS 'same 对得上 / diff 有差异（生成盘点单）/ opening 账上没有、补进来（生成初始库存单）/ left 这次没盘到';
COMMENT ON COLUMN stock_count_results.counted_milli IS '各处加起来的实际数（库存单位，千分之一）；没盘到的为空';

-- ───────────── ⑤ 操作编号的类型 ─────────────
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
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type = ''stock_count'') NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;
