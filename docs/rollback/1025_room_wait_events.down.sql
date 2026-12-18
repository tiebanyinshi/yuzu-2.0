-- 回滚 1025_room_wait_events.sql（排队等房：排队记录与提醒员工通知客人）：删掉排队经过表。
-- 删表不经过只追加的触发器；回滚以后排队、留房照常，排队记录只剩 room_waits 原来几列（排队、最后一次留房、结束），
-- 中间放回过排队、谁几点通知的客人就看不到了。回滚以后代码也要回到 1025 之前的版本。
DROP TABLE IF EXISTS room_wait_events;
DELETE FROM schema_migrations WHERE version = '1025_room_wait_events.sql';
