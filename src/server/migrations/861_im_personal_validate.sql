-- yuzu:no-transaction
-- 接 860：单独 VALIDATE 860 在已有的表上加的约束与外键（860 那一批先提交、放掉强锁；校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验，不改数据。回滚：docs/rollback/861_im_personal_validate.down.sql。
ALTER TABLE oa_im_members VALIDATE CONSTRAINT oa_im_members_cleared_check;
ALTER TABLE oa_im_messages VALIDATE CONSTRAINT oa_im_messages_reply_to_fkey;
