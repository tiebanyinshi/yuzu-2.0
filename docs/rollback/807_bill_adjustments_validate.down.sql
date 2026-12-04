-- 回滚 807_bill_adjustments_validate.sql（8.3.30）：只是校验约束，没有要撤的数据；先回滚它，再回滚 806。
DELETE FROM schema_migrations WHERE version = '807_bill_adjustments_validate.sql';
