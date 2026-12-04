-- 回滚 805_staff_auth_quick_validate.sql（8.3.29）：只是校验约束、建索引，没有要撤的数据；先回滚它，再回滚 804（列与约束一并删掉）。
DROP INDEX IF EXISTS staff_auth_card_uid_uq;
DELETE FROM schema_migrations WHERE version = '805_staff_auth_quick_validate.sql';
