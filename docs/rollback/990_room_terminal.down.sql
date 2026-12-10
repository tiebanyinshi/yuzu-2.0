-- 回滚 990_room_terminal.sql：删掉包房终端的四张表、钟单的两列暂停计时，岗位约束去掉「包房终端」。
-- 已经有包房终端账号、绑定、暂停记录、申请或呼叫时中止：先在后台停用并改掉这些账号的岗位，导出留底后再手动处理。
-- 暂停过的钟单回滚后计划下钟时刻不再顺延（paused_seconds 会丢），所以有暂停记录就中止。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM staff WHERE role = 'room_terminal') THEN
    RAISE EXCEPTION '还有岗位是「包房终端」的账号，回滚前请先改掉这些账号的岗位';
  END IF;
  IF EXISTS (SELECT 1 FROM room_terminals) OR EXISTS (SELECT 1 FROM technician_session_pauses)
     OR EXISTS (SELECT 1 FROM room_terminal_requests) OR EXISTS (SELECT 1 FROM room_service_calls) THEN
    RAISE EXCEPTION '已经有包房终端的绑定、暂停、申请或呼叫记录，回滚前请先导出留底';
  END IF;
END $$;
DROP TABLE room_service_calls;
DROP TABLE room_terminal_requests;
DROP TABLE technician_session_pauses;
ALTER TABLE technician_sessions DROP CONSTRAINT technician_sessions_paused_at_check, DROP CONSTRAINT technician_sessions_paused_seconds_check;
ALTER TABLE technician_sessions DROP COLUMN paused_at, DROP COLUMN paused_seconds;
DROP TABLE room_terminals;
DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'staff'::regclass AND conname = 'staff_role_check';
  IF expression IS NULL OR position(' OR (role = ''room_terminal''::text)' IN expression) = 0 THEN
    RAISE EXCEPTION '岗位约束里找不到 990 追加的「包房终端」，请手动核对 staff_role_check';
  END IF;
  ALTER TABLE staff DROP CONSTRAINT staff_role_check;
  EXECUTE format('ALTER TABLE staff ADD CONSTRAINT staff_role_check CHECK (%s)', replace(expression, ' OR (role = ''room_terminal''::text)', ''));
END $$;
DELETE FROM schema_migrations WHERE version = '990_room_terminal.sql';
