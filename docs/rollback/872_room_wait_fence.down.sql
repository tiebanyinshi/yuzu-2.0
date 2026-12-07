-- 回滚 872_room_wait_fence.sql（1206-05）：删掉排队等房的「确认作废」登记，约束去掉 room_wait。先回滚 873；回滚 871 之前先回滚它。
-- 先停服务、先备份；只在回到不带排队等房的版本时执行。会丢掉：排队等房的「确认作废」登记（排队本身与审计记录不动）。
BEGIN;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type = 'room_wait';
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'op_fences'::regclass AND conname = 'op_fences_op_type_check';
  IF expression IS NOT NULL THEN
    expression := replace(expression, ' OR (op_type = ''room_wait''::text)', '');
    ALTER TABLE op_fences DROP CONSTRAINT op_fences_op_type_check;
    EXECUTE format('ALTER TABLE op_fences ADD CONSTRAINT op_fences_op_type_check CHECK (%s)', expression);
  END IF;
END $$;
DELETE FROM schema_migrations WHERE version = '872_room_wait_fence.sql';
COMMIT;
