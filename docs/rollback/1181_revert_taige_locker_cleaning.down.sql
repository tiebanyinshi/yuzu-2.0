-- 回滚 1181_revert_taige_locker_cleaning.sql（恢复 PR #1072 / 1171 所建 locker_clean_ops 与 4 条放宽约束，回到 v8.5.238 结构）。
-- 先停服务、先备份；先回滚 1182_revert_taige_locker_cleaning_validate.down.sql；只在回到本版以前的版本时执行。

BEGIN;

DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'hand_tags'::regclass AND conname = 'hand_tags_service_status_check';
  IF expression IS NOT NULL AND expression NOT LIKE '%cleaning%' THEN
    ALTER TABLE hand_tags DROP CONSTRAINT hand_tags_service_status_check;
    EXECUTE format(
      'ALTER TABLE hand_tags ADD CONSTRAINT hand_tags_service_status_check CHECK ((%s) OR service_status = ''cleaning'')',
      expression
    );
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'locker_sync_states'::regclass AND conname = 'locker_sync_states_desired_mode_check';
  IF expression IS NOT NULL AND expression NOT LIKE '%''out''%' THEN
    ALTER TABLE locker_sync_states DROP CONSTRAINT locker_sync_states_desired_mode_check;
    EXECUTE format(
      'ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_desired_mode_check CHECK ((%s) OR desired_mode = ''out'')',
      expression
    );
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'locker_sync_states'::regclass AND conname = 'locker_sync_states_applied_mode_check';
  IF expression IS NOT NULL AND expression NOT LIKE '%''out''%' THEN
    ALTER TABLE locker_sync_states DROP CONSTRAINT locker_sync_states_applied_mode_check;
    EXECUTE format(
      'ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_applied_mode_check CHECK ((%s) OR applied_mode = ''out'')',
      expression
    );
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'op_fences'::regclass AND conname = 'op_fences_op_type_check';
  IF expression IS NOT NULL AND expression NOT LIKE '%''locker_clean''%' THEN
    ALTER TABLE op_fences DROP CONSTRAINT op_fences_op_type_check;
    EXECUTE format(
      'ALTER TABLE op_fences ADD CONSTRAINT op_fences_op_type_check CHECK ((%s) OR op_type = ''locker_clean'')',
      expression
    );
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS locker_clean_ops (
  client_key    uuid PRIMARY KEY,
  store_id      bigint NOT NULL DEFAULT yuzu_store(),
  op_kind       text NOT NULL,
  request_hash  text NOT NULL,
  tag_id        bigint,
  zone_key      text,
  cleaned_codes text[] NOT NULL DEFAULT '{}'::text[],
  skipped_codes text[] NOT NULL DEFAULT '{}'::text[],
  reason        text NOT NULL,
  operator_id   bigint NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE locker_clean_ops ADD CONSTRAINT locker_clean_ops_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id);
ALTER TABLE locker_clean_ops ADD CONSTRAINT locker_clean_ops_tag_id_fkey FOREIGN KEY (tag_id) REFERENCES hand_tags (id);
ALTER TABLE locker_clean_ops ADD CONSTRAINT locker_clean_ops_operator_id_fkey FOREIGN KEY (operator_id) REFERENCES staff (id);
ALTER TABLE locker_clean_ops ADD CONSTRAINT locker_clean_ops_op_kind_check CHECK (op_kind IN ('single', 'zone'));
ALTER TABLE locker_clean_ops ADD CONSTRAINT locker_clean_ops_zone_key_check CHECK (zone_key IS NULL OR char_length(zone_key) <= 32);
ALTER TABLE locker_clean_ops ADD CONSTRAINT locker_clean_ops_reason_check CHECK (char_length(reason) BETWEEN 2 AND 100);

CREATE INDEX IF NOT EXISTS locker_clean_ops_store_idx ON locker_clean_ops (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS locker_clean_ops_tag_idx ON locker_clean_ops (tag_id) WHERE tag_id IS NOT NULL;

COMMENT ON TABLE locker_clean_ops IS '衣柜清洁完成幂等操作记录（单柜 / 本区批量，docs/LOCKERS_V8149.md 第 9.5 节）：保留原操作编号、请求摘要与实际清扫完成的柜号清单，支持断网后原样重提、查回与确认作废；没有金额列';
COMMENT ON COLUMN locker_clean_ops.client_key IS '前端生成的操作编号（幂等键，单柜与本区清扫共用）';
COMMENT ON COLUMN locker_clean_ops.store_id IS '门店编号';
COMMENT ON COLUMN locker_clean_ops.op_kind IS '清洁操作类型：single 单柜清洁完成 / zone 本区批量清扫完';
COMMENT ON COLUMN locker_clean_ops.request_hash IS '原请求内容 SHA-256 摘要，同一编号重提内容不同时拒绝';
COMMENT ON COLUMN locker_clean_ops.tag_id IS '单柜清洁时的关联手牌编号（hand_tags.id）；本区批量时为空';
COMMENT ON COLUMN locker_clean_ops.zone_key IS '本区批量清扫时的分区键（如 male:A、female:VIP）；单柜时为空';
COMMENT ON COLUMN locker_clean_ops.cleaned_codes IS '本次操作实际恢复为空闲可发的衣柜号快照，重提与查回原样返回';
COMMENT ON COLUMN locker_clean_ops.skipped_codes IS '本区批量清扫时显式排除未清扫的衣柜号快照';
COMMENT ON COLUMN locker_clean_ops.reason IS '清洁说明（2–100 字）';
COMMENT ON COLUMN locker_clean_ops.operator_id IS '经办员工编号（staff.id）';
COMMENT ON COLUMN locker_clean_ops.created_at IS '操作提交时间';

COMMENT ON COLUMN hand_tags.service_status IS '手牌柜使用状态：normal 正常 / cleaning 待清洁（脏柜，结账离场蓝光待清扫）/ paused 暂停使用 / repair 维修中；非 normal 时前台发不出';
COMMENT ON COLUMN locker_sync_states.desired_mode IS '柚子期望下发给泰格的衣柜模式：in 进场解锁（暖色常亮、手牌可开）、out 离场待清洁（蓝光常亮、脏柜待清扫）、free 空闲关锁（灭灯、手牌不可开）';
COMMENT ON COLUMN locker_sync_states.desired_source IS '最近一次触发同步的业务来源（checkin / swap_in / swap_out / checkout / team_leave / pay_by_leave / cancel / clean_done / clean_auto / manual）';
COMMENT ON COLUMN locker_sync_states.applied_mode IS '最近一次确认泰格已生效的衣柜模式（in / out / free）';

DELETE FROM schema_migrations WHERE version = '1181_revert_taige_locker_cleaning.sql';

COMMIT;
