-- 回滚 1176_mp_support.sql（小程序线 0.6.0 官方客服部在线客服咨询）。
-- 执行前先停服务、备份数据库。已有客服会话、消息或工单资料时拒绝自动删除，避免误丢记录；空表回滚后可重新升级。
BEGIN;
LOCK TABLE mp_support_tickets, mp_support_messages, mp_support_sessions IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM mp_support_tickets)
     OR EXISTS (SELECT 1 FROM mp_support_messages)
     OR EXISTS (SELECT 1 FROM mp_support_sessions) THEN
    RAISE EXCEPTION '已有小程序客服会话、消息或工单资料，拒绝自动回滚 1176_mp_support.sql';
  END IF;
END $$;
DROP TABLE mp_support_tickets;
DROP TABLE mp_support_messages;
DROP TABLE mp_support_sessions;
DELETE FROM schema_migrations WHERE version = '1176_mp_support.sql';
COMMIT;
