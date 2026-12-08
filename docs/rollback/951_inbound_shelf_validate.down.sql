-- 回滚 951_inbound_shelf_validate.sql（库存入库优化）：只校验过约束，没有要撤的东西（约束随 950 的回滚一起删）；先回滚它，再回滚 950。
DELETE FROM schema_migrations WHERE version = '951_inbound_shelf_validate.sql';
