-- 储值按每笔充值分开扣（docs/WALLET_LOTS.md 第 2–4、7 节，店主 2026-12-25「本次优化方案请你全部自动化，做好就合并」，PENDING_DECISIONS CZT1–CZT18）：
--   ① wallet_lots：每笔充值（期初、合并转入）一批，记起始本金、剩余本金、启用以后花在这一批上的赠金；赠金余额仍只在 bonus_lots.remaining，
--      加 bonus_lots.wallet_lot_id 指到它属于哪一批；
--   ② wallet_lot_moves：批的每一笔变动，只追加；members.wallet_lots_at：这位会员什么时候分好批，空 = 还没分；
--   ③ consumptions.discount_saved：这笔储值消费享受的会员折扣省了多少；
--   ④ 提交时核对：分好批的会员，本金 = 各批剩余之和、赠金 = 挂到批上的赠金批次剩余之和，对不上整笔不提交（漏写一处批账也记不进去）。
-- 没启用（后台「启用日期」为空）时一行都不写，wallet_lots_at 全是空，④ 的触发器不触发，扣款、退款、日结照旧。
-- wallet_lots.hold_request_id 是退款审批（迁移 1131 起）锁住这一批的申请单，那一张迁移再加外键。
-- 风险已知：只建新表、加可空列（不重写表），换一个保护函数（多管一列）；不改已有数据。
-- 回滚：先 docs/rollback/1128_wallet_lots_validate.down.sql，再 docs/rollback/1127_wallet_lots.down.sql。

CREATE TABLE IF NOT EXISTS wallet_lots (
  id              bigserial PRIMARY KEY,
  member_id       bigint NOT NULL REFERENCES members (id),
  store_id        bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  source          text NOT NULL CHECK (source IN ('recharge', 'opening', 'merge', 'carry')),
  recharge_id     bigint REFERENCES recharges (id),
  opening_id      bigint REFERENCES opening_balances (id),
  member_merge_id bigint REFERENCES member_merges (id),
  origin_lot_id   bigint REFERENCES wallet_lots (id),
  principal       bigint NOT NULL CHECK (principal >= 0),
  principal_left  bigint NOT NULL CHECK (principal_left >= 0),
  bonus_used      bigint NOT NULL DEFAULT 0 CHECK (bonus_used >= 0),
  occurred_at     timestamptz NOT NULL,
  refunded_at     timestamptz,
  hold_request_id bigint,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wallet_lots_left_chk CHECK (principal_left <= principal),
  CONSTRAINT wallet_lots_source_doc_chk CHECK (
    (source = 'recharge') = (recharge_id IS NOT NULL)
    AND (source = 'opening') = (opening_id IS NOT NULL)
    AND (source = 'merge') = (member_merge_id IS NOT NULL)
    AND (origin_lot_id IS NULL OR source = 'merge')
  )
);
COMMENT ON TABLE wallet_lots IS '储值批次：每笔充值（期初、合并转入）单独记本金，先充的先花；赠金余额在 bonus_lots（wallet_lot_id 指过来）。金额单位分';
COMMENT ON COLUMN wallet_lots.store_id IS '收款门店（合并搬来的保留原来的）：门店之间的储值结算按它算「谁收的钱」';
COMMENT ON COLUMN wallet_lots.source IS 'recharge 充值 / opening 期初导入 / merge 会员合并转入 / carry 分批前算不到哪一笔的（排最早）';
COMMENT ON COLUMN wallet_lots.origin_lot_id IS '分批以后合并搬来的：来源会员的哪一批；分批前的合并转入为空';
COMMENT ON COLUMN wallet_lots.principal IS '这一批起始本金（分）：收的减去分批前已经退过的；carry 撤销旧消费补不下时会加';
COMMENT ON COLUMN wallet_lots.principal_left IS '这一批还剩的本金（分）';
COMMENT ON COLUMN wallet_lots.bonus_used IS '分批以后花在这一批上的赠金（分），扣掉已撤销的；能退的 = 剩余本金 − 它';
COMMENT ON COLUMN wallet_lots.occurred_at IS '排先后：充值、期初、合并的入账时间（合并搬来的保留原来的）';
COMMENT ON COLUMN wallet_lots.refunded_at IS '这一批退过款的时间；退过的，这一批上的消费不能再撤销';
COMMENT ON COLUMN wallet_lots.hold_request_id IS '正在审批的退款申请单锁住这一批：不能消费、不能撤销回来、不能合并；空 = 没锁';
CREATE INDEX IF NOT EXISTS wallet_lots_member_idx ON wallet_lots (member_id, occurred_at, id);
CREATE INDEX IF NOT EXISTS wallet_lots_store_idx ON wallet_lots (store_id);
CREATE UNIQUE INDEX IF NOT EXISTS wallet_lots_recharge_uq ON wallet_lots (recharge_id) WHERE recharge_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS wallet_lots_opening_uq ON wallet_lots (opening_id) WHERE opening_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS wallet_lots_origin_uq ON wallet_lots (origin_lot_id) WHERE origin_lot_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS wallet_lots_carry_uq ON wallet_lots (member_id) WHERE source = 'carry';
CREATE INDEX IF NOT EXISTS wallet_lots_merge_idx ON wallet_lots (member_merge_id) WHERE member_merge_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS wallet_lots_hold_idx ON wallet_lots (hold_request_id) WHERE hold_request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS wallet_lot_moves (
  id               bigserial PRIMARY KEY,
  lot_id           bigint NOT NULL REFERENCES wallet_lots (id),
  kind             text NOT NULL,
  principal_delta  bigint NOT NULL,
  bonus_delta      bigint NOT NULL,
  bonus_used_delta bigint NOT NULL DEFAULT 0,
  consumption_id   bigint REFERENCES consumptions (id),
  reversal_id      bigint REFERENCES reversals (id),
  expiry_id        bigint REFERENCES bonus_expiries (id),
  member_refund_id bigint REFERENCES member_refunds (id),
  member_merge_id  bigint REFERENCES member_merges (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wallet_lot_moves_kind_chk CHECK (
    (kind IN ('open', 'recharge', 'opening') AND principal_delta >= 0 AND bonus_delta >= 0 AND bonus_used_delta = 0
      AND num_nonnulls(consumption_id, reversal_id, expiry_id, member_refund_id, member_merge_id) = 0)
    OR (kind = 'opening_void' AND principal_delta <= 0 AND bonus_delta <= 0 AND bonus_used_delta = 0
      AND num_nonnulls(consumption_id, reversal_id, expiry_id, member_refund_id, member_merge_id) = 0)
    OR (kind = 'consume' AND principal_delta <= 0 AND bonus_delta <= 0 AND bonus_used_delta = -bonus_delta AND consumption_id IS NOT NULL
      AND num_nonnulls(reversal_id, expiry_id, member_refund_id, member_merge_id) = 0)
    OR (kind = 'reversal' AND principal_delta >= 0 AND bonus_delta >= 0 AND bonus_used_delta = -bonus_delta AND consumption_id IS NOT NULL AND reversal_id IS NOT NULL
      AND num_nonnulls(expiry_id, member_refund_id, member_merge_id) = 0)
    OR (kind = 'refill' AND principal_delta >= 0 AND bonus_delta >= 0 AND bonus_used_delta = 0 AND consumption_id IS NOT NULL AND reversal_id IS NOT NULL
      AND num_nonnulls(expiry_id, member_refund_id, member_merge_id) = 0)
    OR (kind = 'expire' AND principal_delta = 0 AND bonus_delta < 0 AND bonus_used_delta = 0 AND expiry_id IS NOT NULL
      AND num_nonnulls(consumption_id, reversal_id, member_refund_id, member_merge_id) = 0)
    OR (kind IN ('refund', 'settle') AND principal_delta <= 0 AND bonus_delta <= 0 AND bonus_used_delta = 0 AND member_refund_id IS NOT NULL
      AND num_nonnulls(consumption_id, reversal_id, expiry_id, member_merge_id) = 0)
    OR (kind = 'merge_out' AND principal_delta <= 0 AND bonus_delta <= 0 AND bonus_used_delta <= 0 AND member_merge_id IS NOT NULL
      AND num_nonnulls(consumption_id, reversal_id, expiry_id, member_refund_id) = 0)
    OR (kind = 'merge_in' AND principal_delta >= 0 AND bonus_delta >= 0 AND bonus_used_delta >= 0 AND member_merge_id IS NOT NULL
      AND num_nonnulls(consumption_id, reversal_id, expiry_id, member_refund_id) = 0)
  )
);
COMMENT ON TABLE wallet_lot_moves IS '储值批次的每一笔变动（只追加）：批的剩余本金、赠金、花掉的赠金 = 各笔变动之和。金额单位分';
COMMENT ON COLUMN wallet_lot_moves.kind IS 'open 分批时接过来 / recharge 充值 / opening 期初 / opening_void 期初作废 / consume 消费 / reversal 撤销 / refill 撤销分批以前的消费 / expire 赠金到期 / refund 退款 / settle 退款结清转收入 / merge_out 合并转出 / merge_in 合并转入';
COMMENT ON COLUMN wallet_lot_moves.principal_delta IS '本金增减（分）';
COMMENT ON COLUMN wallet_lot_moves.bonus_delta IS '赠金增减（分），与 bonus_lots.remaining 的变动一致';
COMMENT ON COLUMN wallet_lot_moves.bonus_used_delta IS 'wallet_lots.bonus_used 的增减（分）：消费加、撤销减；撤销分批以前的消费不算';
CREATE INDEX IF NOT EXISTS wallet_lot_moves_lot_idx ON wallet_lot_moves (lot_id);
CREATE UNIQUE INDEX IF NOT EXISTS wallet_lot_moves_consume_uq ON wallet_lot_moves (consumption_id, lot_id) WHERE kind = 'consume';
CREATE UNIQUE INDEX IF NOT EXISTS wallet_lot_moves_reversal_uq ON wallet_lot_moves (reversal_id, lot_id) WHERE reversal_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS wallet_lot_moves_consumption_idx ON wallet_lot_moves (consumption_id) WHERE consumption_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS wallet_lot_moves_expiry_idx ON wallet_lot_moves (expiry_id) WHERE expiry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS wallet_lot_moves_refund_idx ON wallet_lot_moves (member_refund_id) WHERE member_refund_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS wallet_lot_moves_merge_idx ON wallet_lot_moves (member_merge_id) WHERE member_merge_id IS NOT NULL;
DROP TRIGGER IF EXISTS wallet_lot_moves_append_only ON wallet_lot_moves;
CREATE TRIGGER wallet_lot_moves_append_only BEFORE UPDATE OR DELETE ON wallet_lot_moves
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();

-- 批只能改余额、退过款的时间与锁；起始本金只有 carry 能加
CREATE OR REPLACE FUNCTION yuzu_wallet_lot_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'wallet_lots 禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.member_id, NEW.store_id, NEW.source, NEW.recharge_id, NEW.opening_id, NEW.member_merge_id, NEW.origin_lot_id, NEW.occurred_at, NEW.created_at)
       IS DISTINCT FROM
     (OLD.id, OLD.member_id, OLD.store_id, OLD.source, OLD.recharge_id, OLD.opening_id, OLD.member_merge_id, OLD.origin_lot_id, OLD.occurred_at, OLD.created_at)
     OR (NEW.principal <> OLD.principal AND NOT (OLD.source = 'carry' AND NEW.principal > OLD.principal)) THEN
    RAISE EXCEPTION 'wallet_lots 只能修改余额、退款时间与锁' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS wallet_lots_guard ON wallet_lots;
CREATE TRIGGER wallet_lots_guard BEFORE UPDATE OR DELETE ON wallet_lots
  FOR EACH ROW EXECUTE FUNCTION yuzu_wallet_lot_guard();

-- 赠金批次指到它属于哪一批储值；挂上以后不能再改
ALTER TABLE bonus_lots ADD COLUMN IF NOT EXISTS wallet_lot_id bigint;
ALTER TABLE bonus_lots DROP CONSTRAINT IF EXISTS bonus_lots_wallet_lot_id_fkey;
ALTER TABLE bonus_lots ADD CONSTRAINT bonus_lots_wallet_lot_id_fkey FOREIGN KEY (wallet_lot_id) REFERENCES wallet_lots (id) NOT VALID;
COMMENT ON COLUMN bonus_lots.wallet_lot_id IS '属于哪一批储值（docs/WALLET_LOTS.md）；空 = 这位会员还没分批';
CREATE OR REPLACE FUNCTION yuzu_bonus_lot_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'bonus_lots 禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.id <> OLD.id OR NEW.member_id <> OLD.member_id OR NEW.source <> OLD.source
     OR NEW.recharge_id IS DISTINCT FROM OLD.recharge_id OR NEW.amount <> OLD.amount
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'bonus_lots 只能修改剩余金额' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.wallet_lot_id IS NOT NULL AND NEW.wallet_lot_id IS DISTINCT FROM OLD.wallet_lot_id THEN
    RAISE EXCEPTION 'bonus_lots 挂到储值批次以后不能再改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE members ADD COLUMN IF NOT EXISTS wallet_lots_at timestamptz;
COMMENT ON COLUMN members.wallet_lots_at IS '储值什么时候按每笔充值分好批（docs/WALLET_LOTS.md）；空 = 还没分，扣款照总额';
ALTER TABLE consumptions ADD COLUMN IF NOT EXISTS discount_saved bigint;
ALTER TABLE consumptions DROP CONSTRAINT IF EXISTS consumptions_discount_saved_chk;
ALTER TABLE consumptions ADD CONSTRAINT consumptions_discount_saved_chk CHECK (discount_saved IS NULL OR discount_saved >= 0) NOT VALID;
COMMENT ON COLUMN consumptions.discount_saved IS '这笔储值消费享受的会员折扣省了多少（分）：结账的会员折扣按「储值付的 ÷ 折后应付」分摊；空 = 升级前没记';

-- 提交时核对：分好批的会员，余额 = 各批之和
CREATE OR REPLACE FUNCTION yuzu_wallet_lots_balance_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE m record; p bigint; b bigint;
BEGIN
  SELECT principal_balance, bonus_balance INTO m FROM members WHERE id = NEW.id;
  SELECT coalesce(sum(principal_left), 0) INTO p FROM wallet_lots WHERE member_id = NEW.id;
  SELECT coalesce(sum(remaining), 0) INTO b FROM bonus_lots WHERE member_id = NEW.id AND wallet_lot_id IS NOT NULL;
  IF m.principal_balance <> p OR m.bonus_balance <> b THEN
    RAISE EXCEPTION '会员 % 的储值批次与余额不一致（本金 % / %，赠金 % / %），已阻止本次记账', NEW.id, p, m.principal_balance, b, m.bonus_balance USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS members_wallet_lots_balance ON members;
CREATE CONSTRAINT TRIGGER members_wallet_lots_balance AFTER UPDATE ON members DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.wallet_lots_at IS NOT NULL AND (NEW.principal_balance, NEW.bonus_balance, NEW.wallet_lots_at)
                                                    IS DISTINCT FROM (OLD.principal_balance, OLD.bonus_balance, OLD.wallet_lots_at))
  EXECUTE FUNCTION yuzu_wallet_lots_balance_check();
