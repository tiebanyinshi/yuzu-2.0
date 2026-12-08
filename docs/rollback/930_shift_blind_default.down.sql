-- 回滚 930_shift_blind_default.sql（收银台改版 CX72 交班盲点默认开）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 旧版本把存成 true 的照样当作开、没存这一项的当作关；分不出哪些是 930 改的、哪些是店里自己打开的，所以不改设置，
-- 只去掉迁移记录。回到旧版本以后要关的在「后台 → 手牌与前台 → 收银台」关。
DELETE FROM schema_migrations WHERE version = '930_shift_blind_default.sql';
