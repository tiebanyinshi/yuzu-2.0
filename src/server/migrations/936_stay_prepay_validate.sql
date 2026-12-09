-- yuzu:no-transaction
-- 收银台改版 ⑤a 接 935：两条外键、CHECK 与授权用途约束单独 VALIDATE，再建两条部分索引（只有买单不离场的预付有值，行很少；同 803 不用 CONCURRENTLY）。
-- 已做过的再跑一遍什么也不做。风险已知：只校验约束、建索引，不改数据。回滚：docs/rollback/936_stay_prepay_validate.down.sql。
ALTER TABLE tag_deposits VALIDATE CONSTRAINT tag_deposits_pay_tx_id_fkey;
ALTER TABLE tag_deposits VALIDATE CONSTRAINT tag_deposits_paid_in_checkout_id_fkey;
ALTER TABLE tag_deposits VALIDATE CONSTRAINT tag_deposits_pay_tx_chk;
ALTER TABLE auth_grants VALIDATE CONSTRAINT auth_grants_purpose_check;
CREATE INDEX IF NOT EXISTS tag_deposits_pay_tx_idx ON tag_deposits (pay_tx_id) WHERE pay_tx_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tag_deposits_paid_in_checkout_idx ON tag_deposits (paid_in_checkout_id) WHERE paid_in_checkout_id IS NOT NULL;
