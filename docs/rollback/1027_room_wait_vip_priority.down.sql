-- 回滚 1027_room_wait_vip_priority.sql（须先回滚 1028）：移除排队等房目标房型/VIP/优先保护列、候排优先保护列与 vip_queue_state 表。
-- 若仍有未结束的排队或候排正在使用优先保护、目标房型或 VIP 排队，先中止避免丢失业务状态。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM room_waits WHERE status IN ('waiting', 'held') AND (target_category_id IS NOT NULL OR vip OR priority_protected_at IS NOT NULL)) THEN
    RAISE EXCEPTION '还有进行中的 VIP / 目标房型 / 优先保护排队等房记录，回滚前请先处理或导出留底';
  END IF;
  IF EXISTS (SELECT 1 FROM room_registrations WHERE status = 'open' AND priority_protected_at IS NOT NULL) THEN
    RAISE EXCEPTION '还有进行中的候排优先保护登记，回滚前请先完成补排或处理';
  END IF;
END $$;

DROP TABLE IF EXISTS vip_queue_state;

ALTER TABLE room_registrations DROP CONSTRAINT IF EXISTS room_registrations_priority_protected_check;
ALTER TABLE room_registrations DROP CONSTRAINT IF EXISTS room_registrations_priority_protected_by_fkey;
ALTER TABLE room_registrations DROP COLUMN IF EXISTS priority_protected_by;
ALTER TABLE room_registrations DROP COLUMN IF EXISTS priority_protected_at;

ALTER TABLE room_waits DROP CONSTRAINT IF EXISTS room_waits_priority_protected_check;
ALTER TABLE room_waits DROP CONSTRAINT IF EXISTS room_waits_priority_protected_by_fkey;
ALTER TABLE room_waits DROP CONSTRAINT IF EXISTS room_waits_target_category_id_fkey;
ALTER TABLE room_waits DROP COLUMN IF EXISTS priority_protected_by;
ALTER TABLE room_waits DROP COLUMN IF EXISTS priority_protected_at;
ALTER TABLE room_waits DROP COLUMN IF EXISTS vip;
ALTER TABLE room_waits DROP COLUMN IF EXISTS target_category_id;

DELETE FROM schema_migrations WHERE version = '1027_room_wait_vip_priority.sql';
