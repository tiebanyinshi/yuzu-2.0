-- 回滚 1186_mp_invite_claim_owner_validate.sql：校验不更改内容，先回滚本项，再处理 1185_mp_invite_claim_owner.down.sql。
DELETE FROM schema_migrations WHERE version = '1186_mp_invite_claim_owner_validate.sql';
