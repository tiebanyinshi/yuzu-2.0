-- yuzu:no-transaction
-- 接 1137：新约束与外键单独 VALIDATE，再建协议单位外键的索引（部分索引：只有团员挂账的预付有值，行很少；同 803、936 不用 CONCURRENTLY）。
-- 重复执行不报错、不多改。
-- 风险已知：只校验约束、建索引，不改数据；已有的行新列都是空或默认值，收款方式只放宽，VALIDATE 不会失败。
-- 回滚：docs/rollback/1138_team_leave_tenders_validate.down.sql。
ALTER TABLE tag_deposits VALIDATE CONSTRAINT tag_deposits_method_check;
ALTER TABLE tag_deposits VALIDATE CONSTRAINT tag_deposits_ar_account_id_fkey;
ALTER TABLE tag_deposits VALIDATE CONSTRAINT tag_deposits_carried_chk;
ALTER TABLE tag_deposits VALIDATE CONSTRAINT tag_deposits_account_chk;
ALTER TABLE tag_deposits VALIDATE CONSTRAINT tag_deposits_fx_chk;
ALTER TABLE ar_charges VALIDATE CONSTRAINT ar_charges_note_chk;
ALTER TABLE visit_group_buys VALIDATE CONSTRAINT visit_group_buys_leave_cents_chk;
CREATE INDEX IF NOT EXISTS tag_deposits_ar_account_idx ON tag_deposits (ar_account_id) WHERE ar_account_id IS NOT NULL;
