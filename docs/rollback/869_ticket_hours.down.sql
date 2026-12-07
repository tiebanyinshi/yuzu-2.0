-- 回滚 869_ticket_hours.sql（门票 12 / 24 小时拆成两种票种，店主 2026-12-07）。先回滚 870；先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：票种的「时长」。12 / 24 小时票回到旧版就是两档票种：价与含几餐都还在原来的两档列里——24 小时票两档一样（不满 12 小时也收这个价）；
-- 12 小时票的 24 小时档是两张 12 小时的价（旧版超过 12 小时就按它收，不会换成 24 小时的票）。回滚后请在「门票」里核对这几种票的 24 小时档。
BEGIN;
ALTER TABLE ticket_types DROP CONSTRAINT IF EXISTS ticket_types_hours_check;
ALTER TABLE ticket_types DROP COLUMN IF EXISTS hours;
DELETE FROM schema_migrations WHERE version = '869_ticket_hours.sql';
COMMIT;
