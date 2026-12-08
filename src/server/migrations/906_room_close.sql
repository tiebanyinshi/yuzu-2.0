-- 餐厅第 4 批：包房结单（店主 2026-12-06、12-07，docs/DINING_BUFFET_ROOM.md 第 5.3 节，ZB4、ZB14、ZB28–ZB30）。
-- 结单是在原有的「转挂账」上补齐的（ZB28）：包房用完餐结单，账单挂起、到收银台结，包房变「待清台」；客人还要加菜先「撤销结单」。
--   table_sessions.park_kind：转挂账的是哪一种——park 转挂账（散台，低消没结清、之后跟进的）/ close 包房结单。
--     没转挂账的也是 park（默认值，不改已有行）；close 时一定在转挂账（parked_at 有值）；撤销结单回到 park、parked_at 清空。
--   table_events.kind 追加 room_close（结单）、room_reopen（撤销结单，要写原因）：在当时的约束表达式上追加，不照旧名单重建。
-- 新约束先 NOT VALID，907 再单独 VALIDATE。不加操作编号类型（结单、撤销结单用桌台动作的 table_state）。
-- 风险已知：已有表加一列（有默认值，不改已有行的值）；table_events 放宽 kind 的约束（只多两种）。
-- 回滚：docs/rollback/907_room_close_validate.down.sql、docs/rollback/906_room_close.down.sql。

ALTER TABLE table_sessions ADD COLUMN park_kind text NOT NULL DEFAULT 'park';
ALTER TABLE table_sessions ADD CONSTRAINT table_sessions_park_kind_check CHECK (park_kind IN ('park', 'close') AND (park_kind = 'park' OR parked_at IS NOT NULL)) NOT VALID;
COMMENT ON COLUMN table_sessions.park_kind IS '转挂账的是哪一种：park 转挂账（散台，低消没结清、之后跟进）/ close 包房结单（用完餐、包房待清台、账单到收银台结）；没转挂账的为 park';

DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'table_events'::regclass AND conname = 'table_events_kind_check';
  IF expression IS NULL THEN
    RAISE EXCEPTION 'table_events_kind_check 不在，不能追加结单的种类';
  END IF;
  ALTER TABLE table_events DROP CONSTRAINT table_events_kind_check;
  EXECUTE format('ALTER TABLE table_events ADD CONSTRAINT table_events_kind_check CHECK ((%s) OR kind IN (''room_close'', ''room_reopen'')) NOT VALID', expression);
END $$;
ALTER TABLE table_events ADD CONSTRAINT table_events_room_reopen_reason_check CHECK (kind <> 'room_reopen' OR char_length(btrim(reason)) >= 2) NOT VALID;
