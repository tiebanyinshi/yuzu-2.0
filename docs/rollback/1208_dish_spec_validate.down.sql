-- 回滚 1208_dish_spec_validate.sql（饮品/菜品基础规格与容量 CHECK 校验）：VALIDATE 不用撤，只删登记。先回滚它，再回滚 1207。
DELETE FROM schema_migrations WHERE version = '1208_dish_spec_validate.sql';
