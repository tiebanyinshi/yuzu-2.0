-- 回滚 931_inbound_shelves_validate.sql（库存入库优化）：只校验过外键，没有要撤的东西（外键随 930 的回滚一起删）；先回滚它，再回滚 930。
DELETE FROM schema_migrations WHERE version = '931_inbound_shelves_validate.sql';
