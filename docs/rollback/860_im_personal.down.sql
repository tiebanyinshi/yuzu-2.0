-- 回滚 860_im_personal.sql：先回滚 861。会丢掉：置顶、免打扰、清空与删除聊天的位置、只对自己隐藏的消息、引用关系、员工头像（头像图片的附件留着，按附件清理规则处理）。
DROP TABLE oa_staff_avatars;
DROP TABLE oa_im_message_hides;
DROP INDEX oa_im_messages_reply_to_idx;
ALTER TABLE oa_im_messages DROP CONSTRAINT oa_im_messages_reply_to_fkey;
ALTER TABLE oa_im_messages DROP COLUMN reply_to_id;
ALTER TABLE oa_im_members DROP CONSTRAINT oa_im_members_cleared_check;
ALTER TABLE oa_im_members DROP COLUMN pinned, DROP COLUMN muted, DROP COLUMN cleared_message_id, DROP COLUMN hidden_message_id;
DELETE FROM schema_migrations WHERE version = '860_im_personal.sql';
