-- 泰格锁具 V4.0 离场蓝光待清洁闭环、三态同步与清洁操作幂等恢复（店主 2026-12-28，docs/LOCKERS_V8149.md 第 9.5 节）：
--   ① 增量扩展 hand_tags_service_status_check，新增 cleaning（待清洁/脏柜）：结账/先离场/换牌旧柜在接通泰格同步且开启离场待清洁时自动进入 cleaning，
--      发卡台自动拦截不可重发；服务员刷泰格清扫卡或柜况页确认清洁完成后恢复 normal 并灭灯锁柜；
--   ② 增量扩展 locker_sync_states_desired_mode_check 与 locker_sync_states_applied_mode_check，新增 out（泰格离场蓝光待清扫模式，/clothes/setCabinetOut）；
--   ③ 增量扩展 op_fences_op_type_check，新增 locker_clean，并新建 locker_clean_ops 幂等操作记录表（单柜/本区清洁完成支持断网后原样重提、查回与确认作废）；
--   ④ 同步更新列注释，不改任何已有账本、手牌或业务数据；所有新增与放宽的约束均先 NOT VALID，由 1172 再 VALIDATE。
-- 回滚：先 docs/rollback/1172_taige_locker_cleaning_validate.down.sql，再 docs/rollback/1171_taige_locker_cleaning.down.sql。

-- 风险已知：仅放宽已有 CHECK 约束允许新增枚举值（cleaning / out / locker_clean）并新建空表 locker_clean_ops，所有外键与 CHECK 均以 NOT VALID 创建，不改已有数据、不锁表扫全表
DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'hand_tags'::regclass AND conname = 'hand_tags_service_status_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原 hand_tags_service_status_check 约束不存在'; END IF;
  IF expression NOT LIKE '%cleaning%' THEN
    ALTER TABLE hand_tags DROP CONSTRAINT hand_tags_service_status_check;
    EXECUTE format(
      'ALTER TABLE hand_tags ADD CONSTRAINT hand_tags_service_status_check CHECK ((%s) OR service_status = ''cleaning'') NOT VALID',
      expression
    );
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'locker_sync_states'::regclass AND conname = 'locker_sync_states_desired_mode_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原 locker_sync_states_desired_mode_check 约束不存在'; END IF;
  IF expression NOT LIKE '%''out''%' THEN
    ALTER TABLE locker_sync_states DROP CONSTRAINT locker_sync_states_desired_mode_check;
    EXECUTE format(
      'ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_desired_mode_check CHECK ((%s) OR desired_mode = ''out'') NOT VALID',
      expression
    );
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'locker_sync_states'::regclass AND conname = 'locker_sync_states_applied_mode_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原 locker_sync_states_applied_mode_check 约束不存在'; END IF;
  IF expression NOT LIKE '%''out''%' THEN
    ALTER TABLE locker_sync_states DROP CONSTRAINT locker_sync_states_applied_mode_check;
    EXECUTE format(
      'ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_applied_mode_check CHECK ((%s) OR applied_mode = ''out'') NOT VALID',
      expression
    );
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'op_fences'::regclass AND conname = 'op_fences_op_type_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原 op_fences_op_type_check 约束不存在'; END IF;
  IF expression NOT LIKE '%''locker_clean''%' THEN
    ALTER TABLE op_fences DROP CONSTRAINT op_fences_op_type_check;
    EXECUTE format(
      'ALTER TABLE op_fences ADD CONSTRAINT op_fences_op_type_check CHECK ((%s) OR op_type = ''locker_clean'') NOT VALID',
      expression
    );
  END IF;
END $$;

CREATE TABLE locker_clean_ops (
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

ALTER TABLE locker_clean_ops ADD CONSTRAINT locker_clean_ops_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE locker_clean_ops ADD CONSTRAINT locker_clean_ops_tag_id_fkey FOREIGN KEY (tag_id) REFERENCES hand_tags (id) NOT VALID;
ALTER TABLE locker_clean_ops ADD CONSTRAINT locker_clean_ops_operator_id_fkey FOREIGN KEY (operator_id) REFERENCES staff (id) NOT VALID;
ALTER TABLE locker_clean_ops ADD CONSTRAINT locker_clean_ops_op_kind_check CHECK (op_kind IN ('single', 'zone')) NOT VALID;
ALTER TABLE locker_clean_ops ADD CONSTRAINT locker_clean_ops_zone_key_check CHECK (zone_key IS NULL OR char_length(zone_key) <= 32) NOT VALID;
ALTER TABLE locker_clean_ops ADD CONSTRAINT locker_clean_ops_reason_check CHECK (char_length(reason) BETWEEN 2 AND 100) NOT VALID;

CREATE INDEX locker_clean_ops_store_idx ON locker_clean_ops (store_id, created_at DESC);
CREATE INDEX locker_clean_ops_tag_idx ON locker_clean_ops (tag_id) WHERE tag_id IS NOT NULL;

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
