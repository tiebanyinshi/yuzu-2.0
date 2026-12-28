-- 小程序在线客服与客服部坐席工作台（方案 B 全自研闭环，小程序线）：
--   ① mp_support_sessions：小程序顾客与客服部的会话——支持智能初诊（bot）、排队转人工（queued）、人工接待中（active）、
--      已结束（closed）；未绑定游客与已绑定会员均可发起，同一 openid 同一时刻至多一条未关闭会话；结束会话后记录 1–5 星评价。
--   ② mp_support_messages：会话消息（只追加）——顾客、智能客服、人工坐席、系统事件消息；支持业务卡片 jsonb、client_key 幂等防重发、
--      以及顾客对智能客服回复的「有帮助 / 没解决」轻反馈。
--   ③ mp_support_tickets：非人工时段留言单与低分主管回访单——生成 CS-YYYYMMDD-NNN 工单号流转至后台客服部工作台，记录回访进度与经办人。
-- 仅建新表，不改动资金/账本/会员核心表；所有外键列均建以它打头的索引，并补齐表与列注释，符合库结构健康检查（schema-health）。

CREATE TABLE mp_support_sessions (
  id                   bigserial PRIMARY KEY,
  openid               text NOT NULL CHECK (openid ~ '^[A-Za-z0-9_-]{6,64}$'),
  binding_id           bigint REFERENCES mp_bindings (id),
  member_id            bigint REFERENCES members (id),
  -- bot 智能接待、queued 排队等人工、active 人工专员接待中、closed 已结束
  mode                 text NOT NULL DEFAULT 'bot' CHECK (mode IN ('bot', 'queued', 'active', 'closed')),
  -- 咨询方向：bill 账单与余额、booking 预约与改期、perk 权益与领礼、feedback 体验与建议、other 其他咨询
  topic                text NOT NULL DEFAULT 'other' CHECK (topic IN ('bill', 'booking', 'perk', 'feedback', 'other')),
  sync_profile         boolean NOT NULL DEFAULT true,
  assigned_staff_id    bigint REFERENCES staff (id),
  queued_at            timestamptz,
  claimed_at           timestamptz,
  closed_at            timestamptz,
  member_unread_count  integer NOT NULL DEFAULT 0 CHECK (member_unread_count >= 0),
  staff_unread_count   integer NOT NULL DEFAULT 0 CHECK (staff_unread_count >= 0),
  last_message_at      timestamptz NOT NULL DEFAULT now(),
  last_message_preview text NOT NULL DEFAULT '',
  rating_score         smallint CHECK (rating_score IS NULL OR rating_score BETWEEN 1 AND 5),
  rating_tags          jsonb NOT NULL DEFAULT '[]'::jsonb,
  rating_callback      boolean NOT NULL DEFAULT false,
  rated_at             timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE mp_support_sessions IS '小程序在线客服会话（小程序线：智能初诊、排队转人工、人工接待与服务评价）';
COMMENT ON COLUMN mp_support_sessions.id IS '客服会话编号';
COMMENT ON COLUMN mp_support_sessions.openid IS '微信用户标识（未绑定游客与已绑定会员均可发起咨询）';
COMMENT ON COLUMN mp_support_sessions.binding_id IS '发起或同步时的有效微信绑定记录（游客为空）';
COMMENT ON COLUMN mp_support_sessions.member_id IS '关联的会员档案编号（游客为空）';
COMMENT ON COLUMN mp_support_sessions.mode IS '会话阶段：bot 智能接待、queued 排队中、active 人工服务中、closed 已结束';
COMMENT ON COLUMN mp_support_sessions.topic IS '咨询方向：bill 账单、booking 预约、perk 权益、feedback 建议、other 其他';
COMMENT ON COLUMN mp_support_sessions.sync_profile IS '转人工时是否同步会员档案摘要给客服专员';
COMMENT ON COLUMN mp_support_sessions.assigned_staff_id IS '当前接待该会话的客服部专员账号';
COMMENT ON COLUMN mp_support_sessions.queued_at IS '发起转人工排队的时间';
COMMENT ON COLUMN mp_support_sessions.claimed_at IS '人工坐席首次接入会话的时间';
COMMENT ON COLUMN mp_support_sessions.closed_at IS '会话结束时间';
COMMENT ON COLUMN mp_support_sessions.member_unread_count IS '顾客端未读消息条数（用于「我的」页红点提醒）';
COMMENT ON COLUMN mp_support_sessions.staff_unread_count IS '坐席端未读消息条数';
COMMENT ON COLUMN mp_support_sessions.last_message_at IS '最近一条消息时间';
COMMENT ON COLUMN mp_support_sessions.last_message_preview IS '最近一条消息摘要';
COMMENT ON COLUMN mp_support_sessions.rating_score IS '会话结束后的 1–5 星满意度评分';
COMMENT ON COLUMN mp_support_sessions.rating_tags IS '满意度标签数组（jsonb）';
COMMENT ON COLUMN mp_support_sessions.rating_callback IS '低分评价时顾客是否申请客服主管电话回访';
COMMENT ON COLUMN mp_support_sessions.rated_at IS '提交满意度评价的时间';
COMMENT ON COLUMN mp_support_sessions.created_at IS '创建时间';
COMMENT ON COLUMN mp_support_sessions.updated_at IS '最后更新时间';

-- 同一微信用户同一时刻至多一条进行中会话
CREATE UNIQUE INDEX mp_support_sessions_openid_open_uq ON mp_support_sessions (openid) WHERE mode <> 'closed';
CREATE INDEX mp_support_sessions_binding_idx ON mp_support_sessions (binding_id) WHERE binding_id IS NOT NULL;
CREATE INDEX mp_support_sessions_member_idx ON mp_support_sessions (member_id) WHERE member_id IS NOT NULL;
CREATE INDEX mp_support_sessions_mode_last_idx ON mp_support_sessions (mode, last_message_at DESC);
CREATE INDEX mp_support_sessions_staff_idx ON mp_support_sessions (assigned_staff_id, mode) WHERE assigned_staff_id IS NOT NULL;

CREATE TABLE mp_support_messages (
  id              bigserial PRIMARY KEY,
  session_id      bigint NOT NULL REFERENCES mp_support_sessions (id),
  client_key      uuid UNIQUE,
  sender_role     text NOT NULL CHECK (sender_role IN ('member', 'bot', 'staff', 'system')),
  sender_staff_id bigint REFERENCES staff (id),
  sender_name     text NOT NULL DEFAULT '',
  content         text NOT NULL DEFAULT '',
  card            jsonb,
  feedback        text CHECK (feedback IS NULL OR feedback IN ('helpful', 'unhelpful')),
  created_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE mp_support_messages IS '小程序在线客服消息明细（含文本、业务卡片与智能回答反馈）';
COMMENT ON COLUMN mp_support_messages.id IS '客服消息编号';
COMMENT ON COLUMN mp_support_messages.session_id IS '所属客服会话编号';
COMMENT ON COLUMN mp_support_messages.client_key IS '幂等操作编号，防止弱网重发产生重复消息';
COMMENT ON COLUMN mp_support_messages.sender_role IS '发送方角色：member 顾客、bot 智能客服、staff 客服坐席、system 系统提示';
COMMENT ON COLUMN mp_support_messages.sender_staff_id IS '客服坐席员工编号（人工回复时填写）';
COMMENT ON COLUMN mp_support_messages.sender_name IS '发送方展示名称';
COMMENT ON COLUMN mp_support_messages.content IS '消息正文';
COMMENT ON COLUMN mp_support_messages.card IS '内嵌业务卡片负载（账单、礼遇、核销指引、转人工建议等）';
COMMENT ON COLUMN mp_support_messages.feedback IS '顾客对智能客服回复的轻反馈：helpful 有帮助、unhelpful 没解决';
COMMENT ON COLUMN mp_support_messages.created_at IS '发送时间';

CREATE INDEX mp_support_messages_session_idx ON mp_support_messages (session_id, id ASC);

CREATE TABLE mp_support_tickets (
  id          bigserial PRIMARY KEY,
  ticket_no   text NOT NULL UNIQUE,
  client_key  uuid UNIQUE,
  openid      text NOT NULL CHECK (openid ~ '^[A-Za-z0-9_-]{6,64}$'),
  binding_id  bigint REFERENCES mp_bindings (id),
  member_id   bigint REFERENCES members (id),
  session_id  bigint REFERENCES mp_support_sessions (id),
  -- offline_message 非时段留言、callback_request 主动预约回电、low_rating 低分主管回访
  source      text NOT NULL CHECK (source IN ('offline_message', 'callback_request', 'low_rating')),
  topic       text NOT NULL DEFAULT 'other' CHECK (topic IN ('bill', 'booking', 'perk', 'feedback', 'other')),
  phone       text NOT NULL DEFAULT '',
  content     text NOT NULL,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'handling', 'resolved')),
  handled_by  bigint REFERENCES staff (id),
  handle_note text NOT NULL DEFAULT '',
  handled_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE mp_support_tickets IS '小程序客服部留言单与低分回访工单';
COMMENT ON COLUMN mp_support_tickets.id IS '客服工单编号';
COMMENT ON COLUMN mp_support_tickets.ticket_no IS '面向顾客展示的服务工单号（如 CS-20261226-001）';
COMMENT ON COLUMN mp_support_tickets.client_key IS '幂等操作编号，防止重复提交留言';
COMMENT ON COLUMN mp_support_tickets.openid IS '提交留言的微信用户标识';
COMMENT ON COLUMN mp_support_tickets.binding_id IS '提交时的有效微信绑定记录（游客为空）';
COMMENT ON COLUMN mp_support_tickets.member_id IS '关联的会员档案编号（游客为空）';
COMMENT ON COLUMN mp_support_tickets.session_id IS '关联的客服会话编号';
COMMENT ON COLUMN mp_support_tickets.source IS '来源：offline_message 非时段留言、callback_request 预约回电、low_rating 低分主管回访';
COMMENT ON COLUMN mp_support_tickets.topic IS '咨询方向：bill 账单、booking 预约、perk 权益、feedback 建议、other 其他';
COMMENT ON COLUMN mp_support_tickets.phone IS '顾客留下的联系电话';
COMMENT ON COLUMN mp_support_tickets.content IS '留言或回访内容';
COMMENT ON COLUMN mp_support_tickets.status IS '处理状态：open 待处理、handling 跟进中、resolved 已回访完结';
COMMENT ON COLUMN mp_support_tickets.handled_by IS '跟进处理的客服部同事账号';
COMMENT ON COLUMN mp_support_tickets.handle_note IS '客服部处理与回访记录';
COMMENT ON COLUMN mp_support_tickets.handled_at IS '完结处理时间';
COMMENT ON COLUMN mp_support_tickets.created_at IS '创建时间';
COMMENT ON COLUMN mp_support_tickets.updated_at IS '最后更新时间';

CREATE INDEX mp_support_tickets_openid_idx ON mp_support_tickets (openid, id DESC);
CREATE INDEX mp_support_tickets_binding_idx ON mp_support_tickets (binding_id) WHERE binding_id IS NOT NULL;
CREATE INDEX mp_support_tickets_member_idx ON mp_support_tickets (member_id) WHERE member_id IS NOT NULL;
CREATE INDEX mp_support_tickets_session_idx ON mp_support_tickets (session_id) WHERE session_id IS NOT NULL;
CREATE INDEX mp_support_tickets_status_idx ON mp_support_tickets (status, id DESC);
