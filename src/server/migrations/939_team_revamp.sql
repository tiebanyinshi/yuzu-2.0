-- 收银台改版 ⑥ 团队（店主 2026-12-07 CX20–CX26，docs/CASHIER_REVAMP.md 第 12 节）：
--   · team_preauths：负责人（主手牌）先离场时登记的银行卡预授权（CX23「预授权为辅」）——金额、POS 参考号、有效期、担保人；
--     状态只能从「登记」改成「完成」（做单，必须填完成参考号）或「撤销」，留经办人与时间；不能删、登记的内容不能改（保护函数）。
--     预授权不是收进来的钱（钱在团队最后一起结账时按刷卡记），只是登记在案：到期前提醒、进日报、算进挂主的保额（CX24）；
--   · team_overage_alerts：负责人走后，团里挂主的合计超过定金 + 预授权（CX24）时记一条，每个团只记一次、只通知一次值班经理；
--   · group_booking_returns：负责人离场以后又回来了（CX25），在原预订下按普通客人另发的那张牌（不在团的同行组里、不是主手牌、不能挂主）；
--   · 操作编号与「确认作废」的类型约束加 team_preauth（预授权的登记、做单、撤销；在当时的约束上追加，写法见 822 / 162）。
-- 三张都是新建的空表：外键随建表一起写、同时建索引；旧表 idempotency_keys / op_fences 换的约束先 NOT VALID，940（不在事务里）再 VALIDATE。
-- 风险已知：只建三张新表、在两条类型约束上追加一种，不改旧数据。
-- 回滚：先 docs/rollback/940_team_revamp_validate.down.sql，再 docs/rollback/939_team_revamp.down.sql。

CREATE TABLE team_preauths (
  id                      bigserial PRIMARY KEY,
  store_id                bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  preauth_no              text NOT NULL UNIQUE,
  group_id                bigint NOT NULL REFERENCES visit_groups (id),
  group_booking_id        bigint NOT NULL REFERENCES group_bookings (id),
  master_visit_id         bigint NOT NULL REFERENCES visits (id),
  amount_cents            bigint NOT NULL CHECK (amount_cents > 0),
  pos_ref                 text NOT NULL CHECK (pos_ref ~ '^[0-9A-Z]{4,32}$'),
  expires_at              timestamptz NOT NULL,
  guarantor               text NOT NULL CHECK (char_length(btrim(guarantor)) BETWEEN 1 AND 32),
  note                    text NOT NULL DEFAULT '' CHECK (char_length(note) <= 100),
  status                  text NOT NULL DEFAULT 'registered' CHECK (status IN ('registered', 'completed', 'voided')),
  business_date           date NOT NULL,
  client_key              uuid NOT NULL UNIQUE,
  registered_by           bigint NOT NULL REFERENCES staff (id),
  registered_at           timestamptz NOT NULL,
  completed_ref           text CHECK (completed_ref IS NULL OR completed_ref ~ '^[0-9A-Z]{4,32}$'),
  completed_amount_cents  bigint CHECK (completed_amount_cents IS NULL OR completed_amount_cents > 0),
  completed_by            bigint REFERENCES staff (id),
  completed_at            timestamptz,
  completed_business_date date,
  voided_by               bigint REFERENCES staff (id),
  voided_at               timestamptz,
  voided_business_date    date,
  void_reason             text CHECK (void_reason IS NULL OR char_length(btrim(void_reason)) BETWEEN 2 AND 100),
  CHECK (expires_at > registered_at),
  CHECK (completed_amount_cents IS NULL OR completed_amount_cents <= amount_cents),
  CHECK ((status = 'completed') = (completed_ref IS NOT NULL AND completed_amount_cents IS NOT NULL AND completed_by IS NOT NULL
                                   AND completed_at IS NOT NULL AND completed_business_date IS NOT NULL)),
  CHECK (status = 'completed' OR (completed_ref IS NULL AND completed_amount_cents IS NULL AND completed_by IS NULL AND completed_at IS NULL AND completed_business_date IS NULL)),
  CHECK ((status = 'voided') = (voided_by IS NOT NULL AND voided_at IS NOT NULL AND voided_business_date IS NOT NULL AND void_reason IS NOT NULL)),
  CHECK (status = 'voided' OR (voided_by IS NULL AND voided_at IS NULL AND voided_business_date IS NULL AND void_reason IS NULL))
);
COMMENT ON TABLE team_preauths IS '收银台改版 CX23：团队负责人（主手牌）先离场时登记的银行卡预授权（定金为主、预授权为辅）。只记在案，钱在团队最后一起结账时按刷卡记；登记 → 完成（做单，填完成参考号）或撤销，不能删、登记内容不能改；金额单位：分';
COMMENT ON COLUMN team_preauths.store_id IS '门店';
COMMENT ON COLUMN team_preauths.preauth_no IS '预授权登记号：YSQ + 营业日 + 当日流水号';
COMMENT ON COLUMN team_preauths.group_id IS '这个团的同行组';
COMMENT ON COLUMN team_preauths.group_booking_id IS '团队预订';
COMMENT ON COLUMN team_preauths.master_visit_id IS '登记时的主手牌来访（负责人）';
COMMENT ON COLUMN team_preauths.amount_cents IS '预授权金额（分）';
COMMENT ON COLUMN team_preauths.pos_ref IS '登记时 POS 小票上的参考号（4–32 位字母或数字）';
COMMENT ON COLUMN team_preauths.expires_at IS '预授权有效期到哪一刻（银行释放的时间）；到期前一天进收银台提醒';
COMMENT ON COLUMN team_preauths.guarantor IS '担保人（持卡人或对接人；担保手续线下办，这里只记名字）';
COMMENT ON COLUMN team_preauths.note IS '备注（可空）';
COMMENT ON COLUMN team_preauths.status IS 'registered 已登记 / completed 已完成（做单）/ voided 已撤销';
COMMENT ON COLUMN team_preauths.business_date IS '登记的营业日（日报按它列「预授权登记」）';
COMMENT ON COLUMN team_preauths.client_key IS '登记的操作编号（同一编号重提返回同一条）';
COMMENT ON COLUMN team_preauths.registered_by IS '登记的员工';
COMMENT ON COLUMN team_preauths.registered_at IS '登记时刻';
COMMENT ON COLUMN team_preauths.completed_ref IS '做单（预授权完成）时 POS 小票上的参考号：完成时必填';
COMMENT ON COLUMN team_preauths.completed_amount_cents IS '做单的金额（分，不超过预授权金额）';
COMMENT ON COLUMN team_preauths.completed_by IS '做单的员工';
COMMENT ON COLUMN team_preauths.completed_at IS '做单时刻';
COMMENT ON COLUMN team_preauths.completed_business_date IS '做单的营业日（日报按它列「预授权完成」）';
COMMENT ON COLUMN team_preauths.voided_by IS '撤销的员工';
COMMENT ON COLUMN team_preauths.voided_at IS '撤销时刻';
COMMENT ON COLUMN team_preauths.voided_business_date IS '撤销的营业日（日报按它列「预授权撤销」）';
COMMENT ON COLUMN team_preauths.void_reason IS '撤销的原因（2–100 字）';
CREATE INDEX team_preauths_store_id_fk_idx ON team_preauths (store_id);
CREATE INDEX team_preauths_group_id_fk_idx ON team_preauths (group_id);
CREATE INDEX team_preauths_group_booking_id_fk_idx ON team_preauths (group_booking_id);
CREATE INDEX team_preauths_master_visit_id_fk_idx ON team_preauths (master_visit_id);
CREATE INDEX team_preauths_registered_by_fk_idx ON team_preauths (registered_by);
CREATE INDEX team_preauths_completed_by_fk_idx ON team_preauths (completed_by) WHERE completed_by IS NOT NULL;
CREATE INDEX team_preauths_voided_by_fk_idx ON team_preauths (voided_by) WHERE voided_by IS NOT NULL;
-- 收银台的到期提醒：还登记着的按有效期找
CREATE INDEX team_preauths_open_expiry_idx ON team_preauths (store_id, expires_at) WHERE status = 'registered';

-- 保护函数：不能删；登记的内容不能改；状态只能从「登记」改成「完成」或「撤销」一次
CREATE FUNCTION yuzu_team_preauth_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '预授权登记禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'registered' AND NEW.status IN ('completed', 'voided')
     AND (NEW.id, NEW.store_id, NEW.preauth_no, NEW.group_id, NEW.group_booking_id, NEW.master_visit_id, NEW.amount_cents, NEW.pos_ref,
          NEW.expires_at, NEW.guarantor, NEW.note, NEW.business_date, NEW.client_key, NEW.registered_by, NEW.registered_at)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.store_id, OLD.preauth_no, OLD.group_id, OLD.group_booking_id, OLD.master_visit_id, OLD.amount_cents, OLD.pos_ref,
          OLD.expires_at, OLD.guarantor, OLD.note, OLD.business_date, OLD.client_key, OLD.registered_by, OLD.registered_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '预授权只能从「已登记」改成「已完成」或「已撤销」，不能修改' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER team_preauths_guard BEFORE UPDATE OR DELETE ON team_preauths
  FOR EACH ROW EXECUTE FUNCTION yuzu_team_preauth_guard();

CREATE TABLE team_overage_alerts (
  group_id       bigint PRIMARY KEY REFERENCES visit_groups (id),
  store_id       bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  exposure_cents bigint NOT NULL CHECK (exposure_cents >= 0),
  cover_cents    bigint NOT NULL CHECK (cover_cents >= 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (exposure_cents > cover_cents)
);
COMMENT ON TABLE team_overage_alerts IS '收银台改版 CX24：负责人先离场以后，团里挂主的合计第一次超过定金 + 预授权的那一刻（每个团只记一次，记的时候通知值班经理一次；只预警，不拦挂主）；金额单位：分';
COMMENT ON COLUMN team_overage_alerts.group_id IS '这个团的同行组（一个团一条）';
COMMENT ON COLUMN team_overage_alerts.store_id IS '门店';
COMMENT ON COLUMN team_overage_alerts.exposure_cents IS '那一刻团里挂主的合计（分）';
COMMENT ON COLUMN team_overage_alerts.cover_cents IS '那一刻押着的定金（团队主牌预付）+ 有效的预授权（分）';
COMMENT ON COLUMN team_overage_alerts.created_at IS '第一次超过的时刻（通知值班经理的时刻）';
CREATE INDEX team_overage_alerts_store_id_fk_idx ON team_overage_alerts (store_id);
CREATE TRIGGER team_overage_alerts_append_only BEFORE UPDATE OR DELETE ON team_overage_alerts
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();

CREATE TABLE group_booking_returns (
  visit_id         bigint PRIMARY KEY REFERENCES visits (id),
  store_id         bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  group_booking_id bigint NOT NULL REFERENCES group_bookings (id),
  master_visit_id  bigint NOT NULL REFERENCES visits (id),
  created_by       bigint NOT NULL REFERENCES staff (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (visit_id <> master_visit_id)
);
COMMENT ON TABLE group_booking_returns IS '收银台改版 CX25：团队负责人先离场以后又回来了，在原预订下按普通客人另发的那张牌（不进团的同行组、不是主手牌、不能挂主）；只追加';
COMMENT ON COLUMN group_booking_returns.visit_id IS '另发的那张牌的来访';
COMMENT ON COLUMN group_booking_returns.store_id IS '门店';
COMMENT ON COLUMN group_booking_returns.group_booking_id IS '原来的团队预订';
COMMENT ON COLUMN group_booking_returns.master_visit_id IS '负责人原来的主手牌来访（已离场）';
COMMENT ON COLUMN group_booking_returns.created_by IS '发牌的员工';
COMMENT ON COLUMN group_booking_returns.created_at IS '发牌时刻';
CREATE INDEX group_booking_returns_store_id_fk_idx ON group_booking_returns (store_id);
CREATE INDEX group_booking_returns_group_booking_id_fk_idx ON group_booking_returns (group_booking_id);
CREATE INDEX group_booking_returns_master_visit_id_fk_idx ON group_booking_returns (master_visit_id);
CREATE INDEX group_booking_returns_created_by_fk_idx ON group_booking_returns (created_by);
CREATE TRIGGER group_booking_returns_append_only BEFORE UPDATE OR DELETE ON group_booking_returns
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();

-- 操作编号与「确认作废」加 team_preauth（读出当时的约束再 OR 上，不照名单重建）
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
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''team_preauth'')) NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;
