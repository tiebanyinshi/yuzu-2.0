-- 泰格锁具 V4.0 离场蓝光待清洁闭环与三态同步（店主 2026-12-28，docs/LOCKERS_V8149.md 第 9.5 节）：
--   ① 增量扩展 hand_tags_service_status_check，新增 cleaning（待清洁/脏柜）：结账/先离场/换牌旧柜在接通泰格同步且开启离场待清洁时自动进入 cleaning，
--      发卡台自动拦截不可重发；服务员刷泰格清扫卡或柜况页确认清洁完成后恢复 normal 并灭灯锁柜；
--   ② 增量扩展 locker_sync_states_desired_mode_check 与 locker_sync_states_applied_mode_check，新增 out（泰格离场蓝光待清扫模式，/clothes/setCabinetOut）；
--   ③ 同步更新列注释，不改任何已有账本、手牌或业务数据；三条约束均先 NOT VALID，由 1172 再 VALIDATE。
-- 回滚：先 docs/rollback/1172_taige_locker_cleaning_validate.down.sql，再 docs/rollback/1171_taige_locker_cleaning.down.sql。

-- 风险已知：仅放宽已有 CHECK 约束允许新增枚举值（cleaning / out），保留全部原有允许值且以 NOT VALID 创建，不改已有数据、不锁表扫全表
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
END $$;

COMMENT ON COLUMN hand_tags.service_status IS '手牌柜使用状态：normal 正常 / cleaning 待清洁（脏柜，结账离场蓝光待清扫）/ paused 暂停使用 / repair 维修中；非 normal 时前台发不出';
COMMENT ON COLUMN locker_sync_states.desired_mode IS '柚子期望下发给泰格的衣柜模式：in 进场解锁（暖色常亮、手牌可开）、out 离场待清洁（蓝光常亮、脏柜待清扫）、free 空闲关锁（灭灯、手牌不可开）';
COMMENT ON COLUMN locker_sync_states.desired_source IS '最近一次触发同步的业务来源（checkin / swap_in / swap_out / checkout / team_leave / pay_by_leave / cancel / clean_done / clean_auto / manual）';
COMMENT ON COLUMN locker_sync_states.applied_mode IS '最近一次确认泰格已生效的衣柜模式（in / out / free）';
