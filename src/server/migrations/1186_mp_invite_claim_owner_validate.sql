-- yuzu:no-transaction
-- 小程序线邀请好友领取归属校验（1185）：无事务校验约束（不堵读写）。
-- 回滚：docs/rollback/1186_mp_invite_claim_owner_validate.down.sql。

ALTER TABLE mp_invites VALIDATE CONSTRAINT mp_invites_claim_openid_hash_check;
ALTER TABLE mp_invites VALIDATE CONSTRAINT mp_invites_claim_openid_hash_status_check;
