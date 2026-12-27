-- 回滚 1170_cashier_discount_wcp_validate.sql：校验没有要还原的结构，只去掉执行记录；接着执行 1169_cashier_discount_wcp.down.sql。
DELETE FROM schema_migrations WHERE version = '1170_cashier_discount_wcp_validate.sql';
