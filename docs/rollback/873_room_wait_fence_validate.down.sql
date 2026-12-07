-- 回滚 873_room_wait_fence_validate.sql（1206-05）：只校验过约束，没有要撤的东西（约束随 872 的回滚一起改回）；先回滚它，再回滚 872。
DELETE FROM schema_migrations WHERE version = '873_room_wait_fence_validate.sql';
