-- 房间价格表第 5 批 5e-2b（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 8 节第 3 条，PENDING_DECISIONS FJ6、FJ52、JG6）：
-- 足浴包房、棋牌房这类按小时的房「能只开房」——客人只用房、不做项目：登记单加一种 room（只开房：不挂项目、不派钟，房间算在用），
-- 照休息大厅的「休息」（rest，迁移 830）那样写一张登记单；开房就计费照价格表按小时收（开房时问「开始计费 / 暂不计费」，FJ6）。
-- 读出当时的约束表达式再 OR 上新种类（不照旧名单重建，写法照 162 / 990），约束先 NOT VALID，1007 再 VALIDATE。
-- 风险已知：只放宽两个 CHECK（各加一个允许的情况），已有的登记单一行不改；不加操作编号类型、岗位。
-- 回滚：先 docs/rollback/1007_room_only_registration_validate.down.sql，再 docs/rollback/1006_room_only_registration.down.sql。

-- 两条约束都照这样放宽：种类（kind_check）加 room；「要么有钟单、要么候排着项目」（session_or_pending，830 起休息不用）也让只开房不用
DO $$
DECLARE kinds text; filled text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO kinds FROM pg_constraint WHERE conrelid = 'room_registrations'::regclass AND conname = 'room_registrations_kind_check';
  SELECT pg_get_expr(conbin, conrelid) INTO filled FROM pg_constraint WHERE conrelid = 'room_registrations'::regclass AND conname = 'room_registrations_session_or_pending';
  IF kinds IS NULL OR filled IS NULL THEN RAISE EXCEPTION '原登记单的种类或钟单约束不存在'; END IF;
  ALTER TABLE room_registrations DROP CONSTRAINT room_registrations_kind_check;
  EXECUTE format('ALTER TABLE room_registrations ADD CONSTRAINT room_registrations_kind_check CHECK ((%s) OR kind = %L) NOT VALID', kinds, 'room');
  ALTER TABLE room_registrations DROP CONSTRAINT room_registrations_session_or_pending;
  EXECUTE format('ALTER TABLE room_registrations ADD CONSTRAINT room_registrations_session_or_pending CHECK ((%s) OR kind = %L) NOT VALID', filled, 'room');
END $$;
COMMENT ON COLUMN room_registrations.kind IS '种类：normal 普通 / bracket 括单 / backfill 补单 / rest 休息大厅床位休息 / room 只开房（不做项目，5e-2b）';
