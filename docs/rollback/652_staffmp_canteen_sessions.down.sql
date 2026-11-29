-- 回滚 652_staffmp_canteen_sessions.sql（docs/ACCOUNT_UNIFY.md 第 4 节）：删「用柚子饭堂账号登录员工小程序」发的会话标记，
-- 并删掉这些会话本身（只在员工小程序里用的饭堂会话），饭堂网页的登录不动。先停服务、先备份。
-- 会丢掉：用饭堂账号登录员工小程序的人要重新登录。饭堂名单、吃饭记录、WCP 账号都不动。
BEGIN;
DELETE FROM canteen_sessions WHERE token_hash IN (SELECT token_hash FROM staffmp_canteen_sessions);
DROP TABLE staffmp_canteen_sessions;
DELETE FROM schema_migrations WHERE version = '652_staffmp_canteen_sessions.sql';
COMMIT;
