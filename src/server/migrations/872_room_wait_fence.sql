-- 1206-05 排队等房的「结果待确认」（Codex #291 第 1 轮）：「确认作废」的业务类型在当时的约束上追加 room_wait
-- （读出原表达式再 OR 上新类型，同 857；不照旧名单重建，别的分支的迁移加的类型不会被覆盖）。排队的编号记在 room_waits.client_key，
-- 不进 idempotency_keys，所以只改 op_fences 这一条。约束先 NOT VALID，873 再校验。
-- 风险已知：只改一条 CHECK 约束，不改数据。回滚：先 docs/rollback/873_room_wait_fence_validate.down.sql，再 docs/rollback/872_room_wait_fence.down.sql。
DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression
    FROM pg_constraint
   WHERE conrelid = 'op_fences'::regclass AND conname = 'op_fences_op_type_check';
  IF expression IS NULL THEN
    RAISE EXCEPTION '找不到 op_fences.op_fences_op_type_check 约束';
  END IF;
  IF position('''room_wait''' IN expression) = 0 THEN
    ALTER TABLE op_fences DROP CONSTRAINT op_fences_op_type_check;
    EXECUTE format('ALTER TABLE op_fences ADD CONSTRAINT op_fences_op_type_check CHECK ((%s) OR op_type IN (''room_wait'')) NOT VALID', expression);
  END IF;
END $$;
