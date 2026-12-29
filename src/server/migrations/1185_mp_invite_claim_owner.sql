-- 小程序线邀请好友领取归属校验（修复 PR #1102 Codex P1 与无绑定领取重放越权）：
--   mp_invites 新增可空列 claim_openid_hash，保存 SHA-256('mp_invite_claim:v1:' || claim_client_key || ':' || openid) 的 64 位小写十六进制摘要。
--   1) 不存储原始微信 openid，且每笔领取的随机 UUID claim_client_key 不同，无法反推或跨邀请关联同一微信用户，兼容 061_mp_invites.sql 隐私约定与 3 年留存策略；
--   2) 会员已绑定其他微信时（invitee_binding_id IS NULL），claimInvite 与 abandonInviteClaim 仍可精确核对原领取人身份，
--      防止跨用户越权重放或误把原领取人的「结果待确认」恢复当作失败。
--   CHECK 约束先 NOT VALID，校验放在 1186_mp_invite_claim_owner_validate.sql（无事务不堵读写）。
-- 回滚：先执行 docs/rollback/1186_mp_invite_claim_owner_validate.down.sql，再执行 docs/rollback/1185_mp_invite_claim_owner.down.sql。

ALTER TABLE mp_invites ADD COLUMN claim_openid_hash text;

COMMENT ON COLUMN mp_invites.claim_openid_hash IS '领取人身份摘要：SHA-256(mp_invite_claim:v1:claim_client_key:openid) 十六进制，用于无绑定领取时的跨用户防重与结果待确认恢复（不存原始 openid）';

ALTER TABLE mp_invites
  ADD CONSTRAINT mp_invites_claim_openid_hash_check
    CHECK (claim_openid_hash IS NULL OR claim_openid_hash ~ '^[0-9a-f]{64}$') NOT VALID;

ALTER TABLE mp_invites
  ADD CONSTRAINT mp_invites_claim_openid_hash_status_check
    CHECK (status = 'used' OR claim_openid_hash IS NULL) NOT VALID;
