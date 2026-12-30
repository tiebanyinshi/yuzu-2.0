-- 亮会员码结账（店主 2026-12-30 LM1–LM14，docs/CASHIER_REVAMP.md 第 22 节）：用储值付款要客人当场给凭证。
--   · wallet_pay_proofs：一次性的「储值付款当场凭证」。收银员扫客人小程序的会员码（mp_code）、刷实体会员卡（card），
--     或值班经理核对手机后 4 位当场授权（grant）以后签发；认会员、签发的收银员与门店，5 分钟内有效，
--     入账时在锁住会员一行以后核销（used_*），一张只能用在一笔上。主键由页面生成，兼作操作编号（同一个编号重提拿回同一张）。
--   · 当场授权加一种用途 wallet_pay（照 162、935 的写法读出当时的约束再 OR 上）。
-- 没有金额以外的账：扣款照旧只记在钱包流水里，这张表只记「凭什么扣」。used_amount 的单位是分。
-- 外键、授权用途约束先 NOT VALID，1190（不在事务里）再 VALIDATE。
-- 风险已知：只加一张新表与一种授权用途，不改已有的行；开关（frontdesk_rules.walletProofRequired）默认关，关着时页面不换凭证、入账不看这张表。
-- 回滚：先 docs/rollback/1190_wallet_pay_proofs_validate.down.sql，再 docs/rollback/1189_wallet_pay_proofs.down.sql。

CREATE TABLE wallet_pay_proofs (
  id           uuid PRIMARY KEY,
  store_id     bigint NOT NULL DEFAULT yuzu_store(),
  member_id    bigint NOT NULL,
  via          text NOT NULL CHECK (via IN ('mp_code', 'card', 'grant')),
  staff_id     bigint NOT NULL,
  request_hash text NOT NULL,
  code_hash    text,
  card_no      text,
  grant_id     uuid,
  approver_id  bigint,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  used_op      text,
  used_ref     text,
  used_amount  bigint,
  CONSTRAINT wallet_pay_proofs_via_chk CHECK (
    (via = 'mp_code') = (code_hash IS NOT NULL)
    AND (via = 'card') = (card_no IS NOT NULL)
    AND (via = 'grant') = (grant_id IS NOT NULL)
    AND (grant_id IS NULL) = (approver_id IS NULL)),
  CONSTRAINT wallet_pay_proofs_used_chk CHECK (
    (used_at IS NULL) = (used_op IS NULL)
    AND (used_at IS NULL) = (used_ref IS NULL)
    AND (used_at IS NULL) = (used_amount IS NULL)
    AND (used_amount IS NULL OR used_amount > 0)),
  CONSTRAINT wallet_pay_proofs_expires_chk CHECK (expires_at > created_at)
);
ALTER TABLE wallet_pay_proofs ADD CONSTRAINT wallet_pay_proofs_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE wallet_pay_proofs ADD CONSTRAINT wallet_pay_proofs_member_id_fkey FOREIGN KEY (member_id) REFERENCES members (id) NOT VALID;
ALTER TABLE wallet_pay_proofs ADD CONSTRAINT wallet_pay_proofs_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES staff (id) NOT VALID;
ALTER TABLE wallet_pay_proofs ADD CONSTRAINT wallet_pay_proofs_approver_id_fkey FOREIGN KEY (approver_id) REFERENCES staff (id) NOT VALID;
ALTER TABLE wallet_pay_proofs ADD CONSTRAINT wallet_pay_proofs_grant_id_fkey FOREIGN KEY (grant_id) REFERENCES auth_grants (id) NOT VALID;
-- 新表是空的，索引直接建：按会员查（兼作外键索引）、一次授权只换一张（兼作外键索引）、同一个会员码只换一张（按码的摘要查近几分钟的）
CREATE INDEX wallet_pay_proofs_member_idx ON wallet_pay_proofs (member_id, created_at);
CREATE UNIQUE INDEX wallet_pay_proofs_grant_uq ON wallet_pay_proofs (grant_id) WHERE grant_id IS NOT NULL;
CREATE INDEX wallet_pay_proofs_code_idx ON wallet_pay_proofs (code_hash, created_at) WHERE code_hash IS NOT NULL;

COMMENT ON TABLE wallet_pay_proofs IS '亮会员码结账 LM1–LM6：储值付款的当场凭证——扫小程序会员码、刷实体会员卡，或值班经理核对手机后 4 位授权以后签发；认会员、收银员与门店，5 分钟内有效、只能用在一笔上，入账时与扣款同一个事务核销。不是账：扣了多少以钱包流水为准';
COMMENT ON COLUMN wallet_pay_proofs.id IS '凭证编号（页面生成的操作编号）：同一个编号、同样的内容重提拿回同一张';
COMMENT ON COLUMN wallet_pay_proofs.via IS '怎么证明客人在场：mp_code 扫小程序会员码（免消费密码）、card 刷实体会员卡、grant 值班经理核对手机后 4 位当场授权（后两种设了消费密码的照旧要输）';
COMMENT ON COLUMN wallet_pay_proofs.staff_id IS '签发给哪位收银员：只有本人能用它入账';
COMMENT ON COLUMN wallet_pay_proofs.request_hash IS '签发请求的摘要（不含会员码原文）：同一个编号换了内容的拒绝';
COMMENT ON COLUMN wallet_pay_proofs.code_hash IS 'mp_code：会员码的 SHA-256。同一个会员码只换一张凭证（一码一付），不存会员码原文';
COMMENT ON COLUMN wallet_pay_proofs.card_no IS 'card：刷的实体卡卡号；入账时再核对这张卡还在用';
COMMENT ON COLUMN wallet_pay_proofs.grant_id IS 'grant：核销的那次当场授权（用途 wallet_pay）；与 approver_id 同时有、同时空';
COMMENT ON COLUMN wallet_pay_proofs.approver_id IS 'grant：授权的值班经理、店总或店主';
COMMENT ON COLUMN wallet_pay_proofs.expires_at IS '过了这个时刻不能再用（签发后 5 分钟）';
COMMENT ON COLUMN wallet_pay_proofs.used_at IS '入账时核销的时刻；空 = 还没用。与 used_op、used_ref、used_amount 同时有、同时空';
COMMENT ON COLUMN wallet_pay_proofs.used_op IS '用在哪种业务上：checkout 结账、table_checkout 桌台结账、tag_deposit 收预付、tag_away_lock 锁牌外出、team_leave 团员离场、consume 会员工作台消费';
COMMENT ON COLUMN wallet_pay_proofs.used_ref IS '那一笔业务的操作编号';
COMMENT ON COLUMN wallet_pay_proofs.used_amount IS '这张凭证一共扣了多少储值（分；同一笔业务里同一位会员的几笔加在一起）';

-- 新的当场授权用途：wallet_pay 客人没带手机也没带卡时用储值付款（LM2、LM7，值班经理、店总、店主可授权；进日报）
DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'auth_grants'::regclass AND conname = 'auth_grants_purpose_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原授权用途约束不存在'; END IF;
  IF position('''wallet_pay''' IN expression) = 0 THEN
    ALTER TABLE auth_grants DROP CONSTRAINT auth_grants_purpose_check;
    EXECUTE format('ALTER TABLE auth_grants ADD CONSTRAINT auth_grants_purpose_check CHECK ((%s) OR purpose = ''wallet_pay'') NOT VALID', expression);
  END IF;
END $$;
