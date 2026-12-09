-- 收银台改版 ⑦（店主 2026-12-07 CX60–CX66、CX49，docs/CASHIER_REVAMP.md 第 13 节）：会员。
--   · members 加消费密码（CX61、CX63）：pay_pin_hash 是 6 位数字的 scrypt 摘要（与登录密码同一套），pay_pin_set_at 是什么时候设的；
--     两列同时有、同时空。会员管理页「取消密码」（CX65）把两列清空；
--   · member_pin_failures（CX61）：一位会员一个营业日输错了几次，满 5 次当天不能再用储值；改密码、取消密码时清掉这一天的计数；
--   · member_pin_events（CX63、CX65）：设、改、取消密码的记录，只追加；取消要写原因（进日报的那一条另记在审计里）；
--   · visits 加谁、什么时候、怎么把会员挂上的（CX60、CX66）：接待时就记的、升级前的三列都空（按开牌的人、开牌时间算）；
--     撤下会员时三列与 member_id 一起清空；
--   · visits 加 pay_by_visit_id（CX49 代付）：这张手牌由哪张来访代付；不能自己付自己；
--   · 「操作编号」与「确认作废」加四种业务类型：撤下会员（member_detach）、设 / 撤代付（visit_pay_by）、
--     设 / 改消费密码（member_pay_pin）、取消消费密码（member_pay_pin_cancel；这两种的编号记在 member_pin_events.client_key）。
-- 外键、CHECK 先 NOT VALID，942（不在事务里）再 VALIDATE 并建索引。
-- 风险已知：只加可空的列、两张新表、几条约束；旧数据新列都空，满足新约束。
-- 回滚：先 docs/rollback/942_cashier_member_validate.down.sql，再 docs/rollback/941_cashier_member.down.sql。

ALTER TABLE members ADD COLUMN pay_pin_hash text, ADD COLUMN pay_pin_set_at timestamptz;
ALTER TABLE members ADD CONSTRAINT members_pay_pin_pair_chk CHECK ((pay_pin_hash IS NULL) = (pay_pin_set_at IS NULL)) NOT VALID;
COMMENT ON COLUMN members.pay_pin_hash IS '收银台改版 CX61：消费密码（6 位数字）的 scrypt 摘要，与登录密码同一套；储值付款、储值押金要输。空 = 没设（储值付款不用输）';
COMMENT ON COLUMN members.pay_pin_set_at IS '收银台改版 CX63：消费密码什么时候设（改）的；与 pay_pin_hash 同时有、同时空。验密码时记下它，入账时对不上（刚改过）要重输';

CREATE TABLE member_pin_failures (
  member_id      bigint NOT NULL,
  business_date  date NOT NULL,
  failures       smallint NOT NULL DEFAULT 0 CHECK (failures >= 0),
  last_failed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, business_date)
);
ALTER TABLE member_pin_failures ADD CONSTRAINT member_pin_failures_member_id_fkey FOREIGN KEY (member_id) REFERENCES members (id) NOT VALID;
COMMENT ON TABLE member_pin_failures IS '收银台改版 CX61：一位会员一个营业日输错消费密码几次（计数，不是流水）；满 5 次这一营业日不能再用储值，换营业日自然解开；改密码、取消密码时清掉。主键第一列兼作外键索引';

CREATE TABLE member_pin_events (
  id            bigserial PRIMARY KEY,
  member_id     bigint NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('set', 'change', 'cancel')),
  staff_id      bigint NOT NULL,
  reason        text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 100),
  client_key    uuid NOT NULL UNIQUE,
  request_hash  text NOT NULL,
  business_date date NOT NULL,
  store_id      bigint NOT NULL DEFAULT yuzu_store(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'cancel' OR char_length(btrim(reason)) >= 2)
);
ALTER TABLE member_pin_events ADD CONSTRAINT member_pin_events_member_id_fkey FOREIGN KEY (member_id) REFERENCES members (id) NOT VALID;
ALTER TABLE member_pin_events ADD CONSTRAINT member_pin_events_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES staff (id) NOT VALID;
ALTER TABLE member_pin_events ADD CONSTRAINT member_pin_events_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
CREATE TRIGGER member_pin_events_append_only BEFORE UPDATE OR DELETE ON member_pin_events FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE member_pin_events IS '收银台改版 CX63、CX65：会员消费密码的设、改、取消记录，只追加；取消（会员管理页，要改资料权限）必写原因。client_key 是操作编号（重提返回原结果），request_hash 不含密码';

ALTER TABLE visits ADD COLUMN member_attached_at timestamptz, ADD COLUMN member_attached_by bigint, ADD COLUMN member_attach_via text;
ALTER TABLE visits ADD CONSTRAINT visits_member_attached_by_fkey FOREIGN KEY (member_attached_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE visits ADD CONSTRAINT visits_member_attach_chk CHECK (
  (member_attached_at IS NULL) = (member_attached_by IS NULL)
  AND (member_attached_at IS NULL) = (member_attach_via IS NULL)
  AND (member_attach_via IS NULL OR member_attach_via IN ('card', 'mp_code', 'phone_grant', 'new_member'))
  AND (member_attached_at IS NULL OR member_id IS NOT NULL)) NOT VALID;
COMMENT ON COLUMN visits.member_attached_at IS '收银台改版 CX66：会员是什么时候挂到这张手牌上的（收银台、发卡台补挂）；空 = 接待时就记的或没有会员（按开牌时间算）';
COMMENT ON COLUMN visits.member_attached_by IS '收银台改版 CX66：谁挂的（挂的人 15 分钟内能自己撤下）；与 member_attached_at 同时有、同时空';
COMMENT ON COLUMN visits.member_attach_via IS '收银台改版 CX60、CX62：怎么挂的——card 刷会员卡、mp_code 扫小程序会员码、phone_grant 值班经理授权按手机号、new_member 当场办卡';

ALTER TABLE visits ADD COLUMN pay_by_visit_id bigint;
ALTER TABLE visits ADD CONSTRAINT visits_pay_by_visit_id_fkey FOREIGN KEY (pay_by_visit_id) REFERENCES visits (id) NOT VALID;
ALTER TABLE visits ADD CONSTRAINT visits_pay_by_self_chk CHECK (pay_by_visit_id IS NULL OR pay_by_visit_id <> id) NOT VALID;
COMMENT ON COLUMN visits.pay_by_visit_id IS '收银台改版 CX49（代付，A11）：这张手牌由哪张来访代付——只能和付钱的那张一起结（付钱的离场它跟着离场）；结账后自然失效。空 = 自己付';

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
    IF position('''member_detach''' IN expression) = 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''member_detach'', ''visit_pay_by'', ''member_pay_pin'', ''member_pay_pin_cancel'')) NOT VALID', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
