-- 发卡台「异常待办、高风险、异常手牌」并成「客人待处理、手牌待处理」（店主 2026-12-27「按这版开发」，docs/GUEST_PENDING.md，GP1–GP12）：
--   · 新表 visit_handlings：客人待处理处理了一次记一行——当时为什么提醒、怎么处理的、谁、几点；结账收齐了钱、未结离店自动消掉的也记一行。
--     只追加，不能改、不能删；发卡台「已处理」页签、日报「敏感操作汇总」、收银台「操作记录」都读它；
--   · 操作编号与「确认作废」追加 guest_handled（读出当时的约束再追加，照 937 的写法）。
-- 外键、CHECK 先 NOT VALID，1161（不在事务里）再 VALIDATE 并建索引。
-- 风险已知：只建一张新表、在当时的约束上追加一种操作类型，不改任何已有数据。
-- 回滚：先 docs/rollback/1161_guest_pending_validate.down.sql，再 docs/rollback/1160_guest_pending.down.sql。

CREATE TABLE visit_handlings (
  id             bigserial PRIMARY KEY,
  store_id       bigint NOT NULL DEFAULT yuzu_store(),
  visit_id       bigint NOT NULL,
  auto           boolean NOT NULL DEFAULT false,
  reasons        text[] NOT NULL,
  note           text NOT NULL,
  overtime_hours smallint,
  debt_cents     bigint,
  incident_ids   bigint[] NOT NULL DEFAULT '{}',
  client_key     uuid,
  business_date  date NOT NULL,
  created_by     bigint NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE visit_handlings ADD CONSTRAINT visit_handlings_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE visit_handlings ADD CONSTRAINT visit_handlings_visit_id_fkey FOREIGN KEY (visit_id) REFERENCES visits (id) NOT VALID;
ALTER TABLE visit_handlings ADD CONSTRAINT visit_handlings_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE visit_handlings ADD CONSTRAINT visit_handlings_reasons_check CHECK (cardinality(reasons) >= 1) NOT VALID;
ALTER TABLE visit_handlings ADD CONSTRAINT visit_handlings_note_check CHECK (char_length(btrim(note)) BETWEEN 2 AND 200) NOT VALID;
ALTER TABLE visit_handlings ADD CONSTRAINT visit_handlings_hours_check CHECK (overtime_hours IS NULL OR (overtime_hours >= 24 AND overtime_hours % 24 = 0)) NOT VALID;
-- 人工处理的带操作编号，结账自动消掉的没有
ALTER TABLE visit_handlings ADD CONSTRAINT visit_handlings_key_check CHECK (auto = (client_key IS NULL)) NOT VALID;
CREATE UNIQUE INDEX visit_handlings_client_key_uq ON visit_handlings (client_key) WHERE client_key IS NOT NULL;

COMMENT ON TABLE visit_handlings IS '客人待处理的处理记录（店主 2026-12-27，docs/GUEST_PENDING.md）：一位客人处理一次记一行，各页的红标一起消；结账收齐了钱、未结离店自动消掉的也记一行。只追加';
COMMENT ON COLUMN visit_handlings.auto IS '是不是自动消掉的（结账收齐了钱）；人工点「已处理」的为 false';
COMMENT ON COLUMN visit_handlings.reasons IS '当时为什么提醒，一样一句（满几小时第几张浴票、挂账多少、上报、未结离店多少），照处理那一刻写下，以后不跟着变';
COMMENT ON COLUMN visit_handlings.note IS '怎么处理的（2–200 字）；自动消掉的写「钱收齐了，自动消掉」';
COMMENT ON COLUMN visit_handlings.overtime_hours IS '这一次处理的是满几小时开始的那张浴票（24、48……）；没有浴票提醒的为空。同一张也记在 visit_overtime_dismissals';
COMMENT ON COLUMN visit_handlings.debt_cents IS '处理那一刻的挂账（分）：不含门票，已减押着的押金、预付；没有挂账提醒的为空。之后要比它再多出一个门槛才重新提醒';
COMMENT ON COLUMN visit_handlings.incident_ids IS '这一次一并写上处理结果的上报、未结离店、超时提醒（visit_incidents）';
COMMENT ON COLUMN visit_handlings.client_key IS '操作编号（idempotency_keys 的 guest_handled）：同一次处理原样重提拿回这一行；自动消掉的为空';

CREATE FUNCTION yuzu_visit_handling_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '客人待处理的处理记录只追加，不能修改或删除';
END $$;
CREATE TRIGGER visit_handlings_guard BEFORE UPDATE OR DELETE ON visit_handlings FOR EACH ROW EXECUTE FUNCTION yuzu_visit_handling_guard();

DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression
    FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NULL THEN RAISE EXCEPTION '原操作类型约束不存在'; END IF;
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type = ''guest_handled'') NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;
