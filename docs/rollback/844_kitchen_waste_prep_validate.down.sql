-- 回滚 844_kitchen_waste_prep_validate.sql（8.4.4）：只是校验约束，没有要撤的数据；先回滚它，再回滚 843。
DELETE FROM schema_migrations WHERE version = '844_kitchen_waste_prep_validate.sql';
