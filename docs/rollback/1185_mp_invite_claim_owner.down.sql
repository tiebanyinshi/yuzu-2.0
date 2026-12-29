-- 回滚 1185_mp_invite_claim_owner.sql（小程序线邀请好友领取归属校验）。
-- 先停服务、先备份；先回滚 1186_mp_invite_claim_owner_validate.down.sql；若已写入 claim_openid_hash 记录，拒绝自动删列以防丢失校验凭据。

DO $$
BEGIN
  LOCK TABLE mp_invites IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM schema_migrations WHERE version = '1186_mp_invite_claim_owner_validate.sql') THEN
    RAISE EXCEPTION '请先回退 1186_mp_invite_claim_owner_validate.sql';
  END IF;
  IF EXISTS (SELECT 1 FROM mp_invites WHERE claim_openid_hash IS NOT NULL) THEN
    RAISE EXCEPTION '已有带领取人身份摘要的邀请记录，拒绝自动删除 claim_openid_hash 列，请保留表结构并人工确认';
  END IF;
  ALTER TABLE mp_invites DROP CONSTRAINT IF EXISTS mp_invites_claim_openid_hash_status_check;
  ALTER TABLE mp_invites DROP CONSTRAINT IF EXISTS mp_invites_claim_openid_hash_check;
  ALTER TABLE mp_invites DROP COLUMN IF EXISTS claim_openid_hash;
  DELETE FROM schema_migrations WHERE version = '1185_mp_invite_claim_owner.sql';
END $$;
