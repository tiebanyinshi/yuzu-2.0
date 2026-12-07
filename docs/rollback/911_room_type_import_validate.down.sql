-- 回滚 911_room_type_import_validate.sql（房型台账导入第二批）：只校验过约束，没有要撤的东西（约束随 910 的回滚一起删）；先回滚它，再回滚 910。
DELETE FROM schema_migrations WHERE version = '911_room_type_import_validate.sql';
