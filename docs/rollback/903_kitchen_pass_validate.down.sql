-- 回滚 903_kitchen_pass_validate.sql（餐厅第 2 批）：只校验过约束，不用撤（902 的回滚整条删掉）。先回滚它，再回滚 902。
DELETE FROM schema_migrations WHERE version = '903_kitchen_pass_validate.sql';
