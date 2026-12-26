-- 团员结账打会员折扣（店主 2026-12-25 CX104，docs/PENDING_DECISIONS.md CX104、CX105，docs/CASHIER_REVAMP.md 第 15.9 节）：
--   · 会员团员结账离场时，按他本人的档阶在自己付的那几行里打一种会员折扣，照折后的收；团队最后一起结账时这几行不再打第二次。
--   · 新表 team_leave_discounts：离场那一刻按哪位会员、哪项权益、付几成、省了多少，和他自己付了哪几行（一次来访一行，只追加）。
--     为什么要存：最后一起结账时会员的档阶、权益、星期几都可能变了，重算就和已经收过的钱对不上；预付那一笔也不能当存放处
--     （券抵完、早先预付够的没有新预付，而且最后结账就退掉了）。
--   · bill_line_discounts.rule 加 team_member：最后一起结账时照存的数记成这几行的自动折扣（写法同团队套餐抵扣 876、按摩礼遇 945），
--     在当时的约束上追加（读出原表达式再 OR），先 NOT VALID。
-- 外键与 CHECK 都先 NOT VALID，1140 再 VALIDATE。重复执行不报错、不多改。
-- 风险已知：只加一张空表、放宽一条 CHECK，不改已有数据、不补历史记录；升级当天已经离场还没一起结的团没有记录，照旧按整张牌算会员折扣。
-- 回滚：先 docs/rollback/1140_team_leave_discount_validate.down.sql，再 docs/rollback/1139_team_leave_discount.down.sql。

CREATE TABLE IF NOT EXISTS team_leave_discounts (
  visit_id         bigint PRIMARY KEY,
  store_id         bigint NOT NULL DEFAULT yuzu_store(),
  member_id        bigint NOT NULL,
  benefit_id       bigint NOT NULL,
  benefit_version  integer NOT NULL,
  rate             smallint NOT NULL,
  base_cents       bigint NOT NULL,
  amount_cents     bigint NOT NULL,
  lines            jsonb NOT NULL,
  cover_ticket     boolean NOT NULL DEFAULT false,
  ticket_cents     bigint NOT NULL DEFAULT 0,
  ticket_hit       boolean NOT NULL DEFAULT false,
  ref              text NOT NULL,
  client_key       uuid NOT NULL,
  business_date    date NOT NULL,
  created_by       bigint NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE team_leave_discounts DROP CONSTRAINT IF EXISTS team_leave_discounts_visit_id_fkey;
ALTER TABLE team_leave_discounts ADD CONSTRAINT team_leave_discounts_visit_id_fkey FOREIGN KEY (visit_id) REFERENCES visits (id) NOT VALID;
ALTER TABLE team_leave_discounts DROP CONSTRAINT IF EXISTS team_leave_discounts_store_id_fkey;
ALTER TABLE team_leave_discounts ADD CONSTRAINT team_leave_discounts_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE team_leave_discounts DROP CONSTRAINT IF EXISTS team_leave_discounts_member_id_fkey;
ALTER TABLE team_leave_discounts ADD CONSTRAINT team_leave_discounts_member_id_fkey FOREIGN KEY (member_id) REFERENCES members (id) NOT VALID;
ALTER TABLE team_leave_discounts DROP CONSTRAINT IF EXISTS team_leave_discounts_benefit_id_fkey;
ALTER TABLE team_leave_discounts ADD CONSTRAINT team_leave_discounts_benefit_id_fkey FOREIGN KEY (benefit_id) REFERENCES benefits (id) NOT VALID;
ALTER TABLE team_leave_discounts DROP CONSTRAINT IF EXISTS team_leave_discounts_created_by_fkey;
ALTER TABLE team_leave_discounts ADD CONSTRAINT team_leave_discounts_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
-- 付几成与 @shared/benefits 的 MIN_DISCOUNT_RATE、MAX_DISCOUNT_RATE 同一个范围；省 0 元的不记
ALTER TABLE team_leave_discounts DROP CONSTRAINT IF EXISTS team_leave_discounts_amount_check;
ALTER TABLE team_leave_discounts ADD CONSTRAINT team_leave_discounts_amount_check
  CHECK (benefit_version >= 1 AND rate BETWEEN 10 AND 99 AND base_cents > 0 AND amount_cents BETWEEN 1 AND base_cents) NOT VALID;
ALTER TABLE team_leave_discounts DROP CONSTRAINT IF EXISTS team_leave_discounts_lines_check;
ALTER TABLE team_leave_discounts ADD CONSTRAINT team_leave_discounts_lines_check CHECK (jsonb_typeof(lines) = 'array') NOT VALID;
-- 门票他自己付了多少与「门票由他自付」一起有、一起没有；没自付的门票折不到
ALTER TABLE team_leave_discounts DROP CONSTRAINT IF EXISTS team_leave_discounts_ticket_check;
ALTER TABLE team_leave_discounts ADD CONSTRAINT team_leave_discounts_ticket_check
  CHECK (ticket_cents >= 0 AND cover_ticket = (ticket_cents > 0) AND (cover_ticket OR NOT ticket_hit)) NOT VALID;
ALTER TABLE team_leave_discounts DROP CONSTRAINT IF EXISTS team_leave_discounts_ref_check;
ALTER TABLE team_leave_discounts ADD CONSTRAINT team_leave_discounts_ref_check CHECK (char_length(btrim(ref)) BETWEEN 1 AND 64) NOT VALID;
CREATE INDEX IF NOT EXISTS team_leave_discounts_store_id_idx ON team_leave_discounts (store_id);
CREATE INDEX IF NOT EXISTS team_leave_discounts_member_id_idx ON team_leave_discounts (member_id);
CREATE INDEX IF NOT EXISTS team_leave_discounts_benefit_id_idx ON team_leave_discounts (benefit_id);

COMMENT ON TABLE team_leave_discounts IS 'CX104：会员团员结账离场时打的会员折扣（一次来访一行，只追加）；团队最后一起结账、反结账重结都照它记成那几行的自动折扣（bill_line_discounts.rule = team_member），这几行不再打第二次。金额单位：分';
COMMENT ON COLUMN team_leave_discounts.visit_id IS '哪位团员（一次来访只离场一次）';
COMMENT ON COLUMN team_leave_discounts.store_id IS '门店';
COMMENT ON COLUMN team_leave_discounts.member_id IS '按哪位会员打的（他本人）';
COMMENT ON COLUMN team_leave_discounts.benefit_id IS '按哪项折扣权益';
COMMENT ON COLUMN team_leave_discounts.benefit_version IS '离场那一刻这项权益的版本';
COMMENT ON COLUMN team_leave_discounts.rate IS '付几成（百分比，90 = 九折）；以后权益改了也照它';
COMMENT ON COLUMN team_leave_discounts.base_cents IS '折到的那几行他自己付的合计（分，折前）';
COMMENT ON COLUMN team_leave_discounts.amount_cents IS '省了多少（分）= base_cents ×（100 − rate）÷ 100，四舍五入到分';
COMMENT ON COLUMN team_leave_discounts.lines IS '他自己付的全部明细：[{line_id 明细编号, amount 自己付了多少（分）, hit 这次折到了没有}]；没折到的也记，最后一起结账时一样不再打会员折扣';
COMMENT ON COLUMN team_leave_discounts.cover_ticket IS '门票（含并进门票的畅玩券）有没有他自己付的部分；门票结账时才挂上账单，记不了明细编号';
COMMENT ON COLUMN team_leave_discounts.ticket_cents IS '门票他自己付了多少（分，折前）';
COMMENT ON COLUMN team_leave_discounts.ticket_hit IS '门票这次折到了没有';
COMMENT ON COLUMN team_leave_discounts.ref IS '折扣的说明（权益、档阶、几折、打哪些），小票与折扣原因用';
COMMENT ON COLUMN team_leave_discounts.client_key IS '离场的操作编号（几张一起离场的是同一个，不加唯一）';
COMMENT ON COLUMN team_leave_discounts.business_date IS '离场那天的营业日';
COMMENT ON COLUMN team_leave_discounts.created_by IS '办离场的人';
COMMENT ON COLUMN team_leave_discounts.created_at IS '记下的时刻';

DROP TRIGGER IF EXISTS team_leave_discounts_append_only ON team_leave_discounts;
CREATE TRIGGER team_leave_discounts_append_only BEFORE UPDATE OR DELETE ON team_leave_discounts FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();

DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'bill_line_discounts'::regclass AND conname = 'bill_line_discounts_rule_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原 bill_line_discounts_rule_check 约束不存在'; END IF;
  IF position('''team_member''' IN expression) = 0 THEN
    ALTER TABLE bill_line_discounts DROP CONSTRAINT bill_line_discounts_rule_check;
    EXECUTE format('ALTER TABLE bill_line_discounts ADD CONSTRAINT bill_line_discounts_rule_check CHECK ((%s) OR rule = ''team_member'') NOT VALID', expression);
  END IF;
END $$;
COMMENT ON COLUMN bill_line_discounts.rule IS '8.2.8：系统按规则打的自动折扣（档 auto）是哪条规则：included_meal 含餐、buffet 自助、first_cup 首杯赠（8.2.19，945 起不再记）、round_off 手牌结账自动抹零（迁移 854）、play_pass 随门票结的娱乐与新生乐园门票（迁移 878）、group_package 团队套餐内用掉的明细（迁移 876）、water_gift 水吧赠饮、massage_gift 按摩礼遇减掉的门票（迁移 945）、team_member 团员结账离场时打过的会员折扣（迁移 1139）；人工打的为空';
