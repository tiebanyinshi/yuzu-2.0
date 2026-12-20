-- 发卡台登记 1 米以下儿童（店主 2026-12-17，docs/KIDS_REGISTRATION.md，docs/PENDING_DECISIONS.md ET 各行）：免票、不发手牌，只登记人数，分男童、女童。
-- 孩子不是一次来访：人数记在带孩子的那位大人的来访上，跟着这张牌结账离店；门票、账单、钱包、交班都不动。
--   ① 新表 visit_kids：一张牌上男童、女童人数的一次增减（只追加）；接待发牌时一起记，在店里改也是追加一行，现在几位＝这张牌所有行相加；
--   ② 「操作编号」与「确认作废」的业务类型在当时的约束上追加 visit_kids（在店里改人数；写法同 1009），约束先 NOT VALID，1016 再校验（连同新表到门店的外键）。
-- 风险已知：只新建一张表、放宽两条 CHECK，不改已有数据。回滚：先 docs/rollback/1016_visit_kids_validate.down.sql，再 docs/rollback/1015_visit_kids.down.sql。
CREATE TABLE visit_kids (
  id bigserial PRIMARY KEY,
  store_id bigint NOT NULL DEFAULT yuzu_store(),
  visit_id bigint NOT NULL REFERENCES visits (id),
  boys smallint NOT NULL,
  girls smallint NOT NULL,
  kind text NOT NULL,
  op_key uuid NOT NULL,
  business_date date NOT NULL,
  created_by bigint NOT NULL REFERENCES staff (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT visit_kids_delta_check CHECK ((boys <> 0 OR girls <> 0) AND boys BETWEEN -9 AND 9 AND girls BETWEEN -9 AND 9),
  CONSTRAINT visit_kids_kind_check CHECK (kind IN ('checkin', 'add', 'mistake', 'left')),
  -- 接待发牌时只会加；在店里只加的记 add，有减的要说是敲错了还是孩子先走了
  CONSTRAINT visit_kids_kind_delta_check CHECK (
    CASE WHEN kind IN ('checkin', 'add') THEN boys >= 0 AND girls >= 0 ELSE boys < 0 OR girls < 0 END
  )
);
ALTER TABLE visit_kids ADD CONSTRAINT visit_kids_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
CREATE INDEX visit_kids_visit_id_idx ON visit_kids (visit_id);
CREATE INDEX visit_kids_created_by_idx ON visit_kids (created_by);
CREATE INDEX visit_kids_store_id_idx ON visit_kids (store_id);
-- 同一次操作在同一张牌上只记一行（接待发牌一次操作记几张牌，每张一行）
CREATE UNIQUE INDEX visit_kids_op_uq ON visit_kids (op_key, visit_id);
CREATE TRIGGER visit_kids_append_only BEFORE UPDATE OR DELETE ON visit_kids
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE visit_kids IS '1 米以下儿童（免票、不发手牌）的登记：一张牌上男童、女童人数的一次增减，只追加；现在几位＝这张牌所有行相加，跟着这张牌结账离店';
COMMENT ON COLUMN visit_kids.store_id IS '所属门店';
COMMENT ON COLUMN visit_kids.visit_id IS '带孩子的那位大人的来访（孩子记在这张牌上）';
COMMENT ON COLUMN visit_kids.boys IS '男童人数的增减（位，正数加、负数减）';
COMMENT ON COLUMN visit_kids.girls IS '女童人数的增减（位，正数加、负数减）';
COMMENT ON COLUMN visit_kids.kind IS 'checkin 接待发牌时登记 / add 在店里加 / mistake 敲错了改 / left 孩子先走了';
COMMENT ON COLUMN visit_kids.op_key IS '这一次操作的编号：接待发牌的编号，或在店里改人数的编号';

DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NULL THEN
      RAISE EXCEPTION '找不到 %.%_op_type_check 约束', t, t;
    END IF;
    IF position('''visit_kids''' IN expression) = 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''visit_kids'')) NOT VALID', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
