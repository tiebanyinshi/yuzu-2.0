-- 回滚 879_play_pass_validate.sql（6 小时浴票 + 畅玩券）：只校验过约束，没有要撤的东西（约束随 878 的回滚一起改回）；先回滚它，再回滚 878。
DELETE FROM schema_migrations WHERE version = '879_play_pass_validate.sql';
