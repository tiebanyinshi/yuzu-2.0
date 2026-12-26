-- yuzu:no-transaction
-- 接 1141：放宽后的约束单独 VALIDATE（团员结账收会员卡，CX103）。重复执行不报错、不多改。
-- 风险已知：只校验约束，不改数据；原来的行都满足原约束，新约束只放宽，VALIDATE 不会失败；VALIDATE 不挡读写。
-- 回滚：docs/rollback/1142_team_leave_wallet_carry_validate.down.sql。
ALTER TABLE tag_deposits VALIDATE CONSTRAINT tag_deposits_reversal_chk;
