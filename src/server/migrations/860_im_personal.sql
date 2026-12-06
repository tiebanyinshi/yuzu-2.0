-- WCP 聊天与个人资料（店主 2026-12-06 CH1–CH7，docs/PENDING_DECISIONS.md，docs/OA.md 第 17 节）：只对自己生效的会话设置、只对自己隐藏的消息、引用回复、员工头像。
--   · 聊天成员行（只管我这一边）：置顶 pinned、免打扰 muted；清空到哪一条 cleared_message_id（这条及以前的消息对我不再显示）；
--     删除聊天时会话的最新一条 hidden_message_id（会话的最新一条还没超过它就不在我的列表里，来了新消息重新出现）；
--   · 消息加引用 reply_to_id（同一会话里的一条，服务端核对）；
--   · 只对自己隐藏的消息 oa_im_message_hides（只追加）；员工头像 oa_staff_avatars（一人一张，换了就换这一行）。
-- 只加列、加表，不改已有数据。外键、CHECK 先 NOT VALID，861 单独 VALIDATE。
-- 回滚：先 docs/rollback/861_im_personal_validate.down.sql，再 docs/rollback/860_im_personal.down.sql。

ALTER TABLE oa_im_members
  ADD COLUMN pinned boolean NOT NULL DEFAULT false,
  ADD COLUMN muted boolean NOT NULL DEFAULT false,
  ADD COLUMN cleared_message_id bigint NOT NULL DEFAULT 0,
  ADD COLUMN hidden_message_id bigint;
ALTER TABLE oa_im_members ADD CONSTRAINT oa_im_members_cleared_check CHECK (cleared_message_id >= 0 AND (hidden_message_id IS NULL OR hidden_message_id >= 0)) NOT VALID;
COMMENT ON COLUMN oa_im_members.pinned IS 'CH3：我把这个会话置顶（只对自己）';
COMMENT ON COLUMN oa_im_members.muted IS 'CH3：我对这个会话免打扰（不算进未读总数、不发新消息提醒；被 @ 照旧提醒）';
COMMENT ON COLUMN oa_im_members.cleared_message_id IS 'CH2：清空、删除聊天到哪一条：这条及以前的消息对我不再显示（0 = 没清过）';
COMMENT ON COLUMN oa_im_members.hidden_message_id IS 'CH2：删除聊天时会话的最新一条；会话的最新一条超过它（来了新消息）才回到我的列表；空 = 没删';

ALTER TABLE oa_im_messages ADD COLUMN reply_to_id bigint;
ALTER TABLE oa_im_messages ADD CONSTRAINT oa_im_messages_reply_to_fkey FOREIGN KEY (reply_to_id) REFERENCES oa_im_messages (id) NOT VALID;
CREATE INDEX oa_im_messages_reply_to_idx ON oa_im_messages (reply_to_id) WHERE reply_to_id IS NOT NULL;
COMMENT ON COLUMN oa_im_messages.reply_to_id IS 'CH5：引用回复的那一条（同一会话，服务端核对）';

CREATE TABLE oa_im_message_hides (
  staff_id   bigint NOT NULL REFERENCES staff (id),
  message_id bigint NOT NULL REFERENCES oa_im_messages (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (staff_id, message_id)
);
CREATE INDEX oa_im_message_hides_message_idx ON oa_im_message_hides (message_id);
COMMENT ON TABLE oa_im_message_hides IS 'CH4：只对自己隐藏的消息（删除一条消息只删自己看到的，别人不受影响）；只追加';
CREATE TRIGGER oa_im_message_hides_append_only BEFORE UPDATE OR DELETE ON oa_im_message_hides
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();

CREATE TABLE oa_staff_avatars (
  staff_id      bigint PRIMARY KEY REFERENCES staff (id),
  attachment_id bigint NOT NULL UNIQUE REFERENCES oa_attachments (id),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE oa_staff_avatars IS 'CH1：员工自己换的头像（一人一张，图片是 OA 附件 ref_type = oa_avatar，在职员工都看得到）；恢复成姓名头像就删掉这一行（审计里有记录）';
