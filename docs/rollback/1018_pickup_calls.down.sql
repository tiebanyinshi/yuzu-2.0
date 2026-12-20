-- 回滚 1018_pickup_calls.sql（水吧功能变更需求：叫号次数存下来）：删掉叫号记录表。
-- 删表不经过只追加的触发器；回滚以后吧台待取餐页的叫号照样念，只是叫了几次不再记。
DROP TABLE IF EXISTS pickup_calls;
DELETE FROM schema_migrations WHERE version = '1018_pickup_calls.sql';
