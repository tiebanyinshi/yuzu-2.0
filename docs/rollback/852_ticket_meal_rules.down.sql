-- 回滚 852_ticket_meal_rules.sql（1205-00 门票与餐票新规则）：先回滚 853。先停服务、先备份；只在回到 1205-00 以前的版本时执行。
-- 会丢掉：票种的「含哪几餐」「这张票吃这一餐的价」「时段票的起止」。已在店的时段票（夜间票）客人回滚以后按普通的 12 小时一段算门票，
-- 夜间票的票种本身留着（票种不能删）：回滚前请在后台把它停用，或改回别的票种。
ALTER TABLE ticket_types DROP CONSTRAINT ticket_types_window_check;
ALTER TABLE ticket_types DROP CONSTRAINT ticket_types_meal_prices_check;
ALTER TABLE ticket_types DROP CONSTRAINT ticket_types_meal_periods_check;
ALTER TABLE ticket_types DROP COLUMN window_end;
ALTER TABLE ticket_types DROP COLUMN window_start;
ALTER TABLE ticket_types DROP COLUMN meal_prices;
ALTER TABLE ticket_types DROP COLUMN meal_periods;
DELETE FROM schema_migrations WHERE version = '852_ticket_meal_rules.sql';
