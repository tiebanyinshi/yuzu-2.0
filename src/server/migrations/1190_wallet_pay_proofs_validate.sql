-- yuzu:no-transaction
-- 亮会员码结账接 1189：五条外键与授权用途约束单独 VALIDATE（新表是空的，授权表只多认一种用途）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束，不改数据。回滚：docs/rollback/1190_wallet_pay_proofs_validate.down.sql。
ALTER TABLE wallet_pay_proofs VALIDATE CONSTRAINT wallet_pay_proofs_store_id_fkey;
ALTER TABLE wallet_pay_proofs VALIDATE CONSTRAINT wallet_pay_proofs_member_id_fkey;
ALTER TABLE wallet_pay_proofs VALIDATE CONSTRAINT wallet_pay_proofs_staff_id_fkey;
ALTER TABLE wallet_pay_proofs VALIDATE CONSTRAINT wallet_pay_proofs_approver_id_fkey;
ALTER TABLE wallet_pay_proofs VALIDATE CONSTRAINT wallet_pay_proofs_grant_id_fkey;
ALTER TABLE auth_grants VALIDATE CONSTRAINT auth_grants_purpose_check;
