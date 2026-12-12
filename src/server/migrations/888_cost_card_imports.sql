-- 成本卡导入加后台页面入口（店主 2026-12-12「正式服不用命令行导成本卡」，docs/COST_CARDS.md 第 12.2 节，PENDING_DECISIONS「成本卡系统」CC37–CC39）：
--   cost_card_imports：每导入一份成本卡表记一行（后台页面与命令行 import-cost-cards 都记）：操作编号（同一编号原样重提返回这一行的结果，
--     查回、确认作废走 ERP 那一套）、文件名与 SHA-256 摘要、导到哪个板块与部门、几张卡、新建与沿用几样原料、快捷成本卡新建 / 换成新卡 / 没变跳过几张。
--     只追加：建好不改、不删（审计 cost_card_import 照旧记一条）；
--   「操作编号」与「确认作废」的业务类型在当时的约束上追加 cost_card_import，先 NOT VALID，889 再校验。
-- 风险已知：新建一张表与它的保护触发器；改两条 CHECK 约束（在当时的表达式上追加，只放宽）。不改数据，不动权限。
-- 回滚：先 docs/rollback/889_cost_card_imports_validate.down.sql，再 docs/rollback/888_cost_card_imports.down.sql。

CREATE TABLE cost_card_imports (
  id              bigserial PRIMARY KEY,
  store_id        bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  -- 这次导入的操作编号（后台页面带的；命令行每次另起一个）：同一编号、同样的内容重提返回这一行，内容不同拒绝
  client_key      uuid NOT NULL UNIQUE,
  request_hash    text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  file_name       text NOT NULL CHECK (char_length(btrim(file_name)) BETWEEN 1 AND 200),
  file_sha256     text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  board           text NOT NULL CHECK (board IN ('dining', 'ent', 'kangmei', 'daily')),
  dept            text CHECK (dept IS NULL OR char_length(dept) BETWEEN 1 AND 40),
  cards           integer NOT NULL CHECK (cards BETWEEN 0 AND 100000),
  items_created   integer NOT NULL CHECK (items_created BETWEEN 0 AND 100000),
  items_reused    integer NOT NULL CHECK (items_reused BETWEEN 0 AND 100000),
  quicks_created  integer NOT NULL CHECK (quicks_created BETWEEN 0 AND 100000),
  quicks_replaced integer NOT NULL CHECK (quicks_replaced BETWEEN 0 AND 100000),
  quicks_same     integer NOT NULL CHECK (quicks_same BETWEEN 0 AND 100000),
  created_by      bigint NOT NULL REFERENCES staff (id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cost_card_imports_quicks_check CHECK (quicks_created + quicks_replaced + quicks_same = cards)
);
CREATE INDEX cost_card_imports_store_idx ON cost_card_imports (store_id, created_at DESC);
CREATE INDEX cost_card_imports_created_by_idx ON cost_card_imports (created_by);
COMMENT ON TABLE cost_card_imports IS '成本卡导入记录（2026-12-12）：每导入一份厨房的成本卡表记一行（后台页面与命令行都记），操作编号唯一；只追加。没有金额列';
COMMENT ON COLUMN cost_card_imports.client_key IS '操作编号：后台页面带的，同一编号原样重提返回这一行；命令行每次另起一个';
COMMENT ON COLUMN cost_card_imports.request_hash IS '原请求的摘要（文件摘要 + 部门 + 预览摘要）：同一编号内容不同的拒绝';
COMMENT ON COLUMN cost_card_imports.file_sha256 IS '导入的文件的 SHA-256（十六进制）';
COMMENT ON COLUMN cost_card_imports.dept IS '导成哪个部门的快捷成本卡（org_departments.key，默认出品部 kitchen）；空 = 不限部门';
COMMENT ON COLUMN cost_card_imports.cards IS '认出的成本卡张数 = 快捷成本卡新建 + 换成新卡 + 没变跳过';

CREATE FUNCTION yuzu_cost_card_import_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '成本卡导入记录只追加，不能改、不能删' USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER cost_card_imports_guard BEFORE UPDATE OR DELETE ON cost_card_imports FOR EACH ROW EXECUTE FUNCTION yuzu_cost_card_import_guard();

-- 「操作编号」与「确认作废」的业务类型：在当时的约束表达式上追加（同 886）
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
    IF position('''cost_card_import''' IN expression) = 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type = ''cost_card_import'') NOT VALID', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
