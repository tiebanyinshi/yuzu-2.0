-- 技师项目与提成 12.08 第 2、3 批（店主 2026-12-08 转《汤崎技师项目与提成系统同步需求汇总2》第 2、3 条，设计见 docs/TECH_COMMISSION_1208.md 第 5–7 节）：
--   ① 项目的「钟型」（单钟 / 双钟，正式表时长后面的括号）与准备分钟（泡池派钟后的准备期，空着按区域、门店默认）；
--   ② 钟单的准备截止时刻（泡池派钟时记下，之后改规则不挪）、过了截止由每分钟的任务处理的时刻、是否记了迟到。
-- 只加可空列与带常量默认值的列（不重写表）；CHECK 先 NOT VALID，973 再 VALIDATE。
-- 风险已知：不改现有数据；旧钟单的准备截止都是空（不算准备期），旧项目的钟型、准备分钟都是空（不显示钟型、按门店默认）。
-- 回滚：先 docs/rollback/973_tech_prep_clock_kind_validate.down.sql，再 docs/rollback/972_tech_prep_clock_kind.down.sql。

ALTER TABLE service_items
  ADD COLUMN clock_kind   text,
  ADD COLUMN prep_minutes integer;
ALTER TABLE service_items ADD CONSTRAINT service_items_clock_kind_check CHECK (clock_kind IN ('single', 'double')) NOT VALID;
ALTER TABLE service_items ADD CONSTRAINT service_items_prep_minutes_check CHECK (prep_minutes BETWEEN 1 AND 60) NOT VALID;
COMMENT ON COLUMN service_items.clock_kind IS '钟型（12.08）：single 单钟、double 双钟（正式表时长后的括号）；空 = 没标';
COMMENT ON COLUMN service_items.prep_minutes IS '泡池派钟后的准备分钟（12.08）：空 = 按区域、门店默认（钟房规则）';

ALTER TABLE technician_sessions
  ADD COLUMN prep_until      timestamptz,
  ADD COLUMN prep_overdue_at timestamptz,
  ADD COLUMN prep_late       boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN technician_sessions.prep_until IS '准备截止（12.08）：泡池派钟进「准备中」时记下（派钟时刻 + 准备分钟），确认到岗才上钟计时；空 = 不是准备期派的';
COMMENT ON COLUMN technician_sessions.prep_overdue_at IS '过了准备截止还没到岗、每分钟的任务处理（提醒、标迟到或自动上钟）的时刻；只处理一次';
COMMENT ON COLUMN technician_sessions.prep_late IS '准备超时记了迟到（门店规则「提醒并标迟到」时，过截止才到岗或任务处理时记）';

CREATE INDEX technician_sessions_prep_due_idx ON technician_sessions (prep_until)
  WHERE status = 'waiting' AND prep_until IS NOT NULL AND prep_overdue_at IS NULL;
