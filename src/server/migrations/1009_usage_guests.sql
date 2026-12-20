-- 房间价格表第 5 批 5e-3b（店主 2026-12-16 JG8，docs/ROOM_PRICE_TABLE.md 第 4.5 节、第 8 节第 6 条）：电竞房、拼豆房按人按小时。
-- 一间一张使用单，房里登记的每张手牌一段（后到的从登记起算、先走的从移出起停），房费按人一段一行挂付费人（默认开单的那位，能改）。
--   ① 新表 space_usage_guests：一张手牌在这张使用单里的一段，谁是付费人；「新房费计价」打开以后、价格表按人按小时的使用单才写；
--   ② 「操作编号」与「确认作废」的业务类型在当时的约束上追加 usage_guest（加人、移出、换付费人；写法同 960），约束先 NOT VALID，1010 再校验（连同新表到门店的外键）。
-- 风险已知：只新建一张表、放宽两条 CHECK，不改已有数据。回滚：先 docs/rollback/1010_usage_guests_validate.down.sql，再 docs/rollback/1009_usage_guests.down.sql。
CREATE TABLE space_usage_guests (
  id bigserial PRIMARY KEY,
  store_id bigint NOT NULL DEFAULT yuzu_store(),
  usage_id bigint NOT NULL REFERENCES space_usages (id),
  visit_id bigint NOT NULL REFERENCES visits (id),
  payer boolean NOT NULL DEFAULT false,
  joined_at timestamptz NOT NULL,
  joined_by bigint NOT NULL REFERENCES staff (id),
  left_at timestamptz,
  left_by bigint REFERENCES staff (id),
  left_kind text,
  CONSTRAINT space_usage_guests_left_check CHECK ((left_at IS NULL) = (left_kind IS NULL) AND (left_at IS NULL OR left_at >= joined_at)),
  CONSTRAINT space_usage_guests_left_kind_check CHECK (left_kind IS NULL OR left_kind IN ('leave', 'end', 'checkout', 'cancel'))
);
ALTER TABLE space_usage_guests ADD CONSTRAINT space_usage_guests_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
CREATE INDEX space_usage_guests_usage_id_idx ON space_usage_guests (usage_id);
CREATE INDEX space_usage_guests_visit_id_idx ON space_usage_guests (visit_id);
CREATE INDEX space_usage_guests_joined_by_idx ON space_usage_guests (joined_by);
CREATE INDEX space_usage_guests_left_by_idx ON space_usage_guests (left_by) WHERE left_by IS NOT NULL;
CREATE INDEX space_usage_guests_store_id_idx ON space_usage_guests (store_id);
-- 一张手牌在一张使用单里同时只有一段；一张使用单同时只有一位付费人
CREATE UNIQUE INDEX space_usage_guests_open_uq ON space_usage_guests (usage_id, visit_id) WHERE left_at IS NULL;
CREATE UNIQUE INDEX space_usage_guests_payer_uq ON space_usage_guests (usage_id) WHERE payer AND left_at IS NULL;
COMMENT ON TABLE space_usage_guests IS '按人按小时的使用单（电竞房、拼豆房，5e-3b）里每张手牌的一段：从登记起算、移出停；房费按人一段一行挂付费人的账单（金额在明细上，这里不存金额）';
COMMENT ON COLUMN space_usage_guests.store_id IS '所属门店';
COMMENT ON COLUMN space_usage_guests.payer IS '房费挂在这位的手牌账单上（默认开单的那位，能改）；一张使用单同时只有一位';
COMMENT ON COLUMN space_usage_guests.left_kind IS '这一段怎么停的：leave 移出 / end 结束使用 / checkout 结账自动移出 / cancel 撤单；没停为空';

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
    IF position('''usage_guest''' IN expression) = 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''usage_guest'')) NOT VALID', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
