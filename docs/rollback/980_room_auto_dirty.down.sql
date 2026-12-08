-- 回滚 980_room_auto_dirty.sql：去掉房态行上「下钟后自动转待清」的两列（只是倒计时的记录；已经自动退房的登记单、房间事件不动）。
ALTER TABLE space_room_states DROP COLUMN auto_dirty_at;
ALTER TABLE space_room_states DROP COLUMN auto_dirty_from;
DELETE FROM schema_migrations WHERE version = '980_room_auto_dirty.sql';
