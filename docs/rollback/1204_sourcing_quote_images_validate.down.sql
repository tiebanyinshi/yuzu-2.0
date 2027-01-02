-- 回滚 1204_sourcing_quote_images_validate.sql（采购登记的报价附截图）：VALIDATE 不用撤，只删登记。先回滚它，再回滚 1203。
DELETE FROM schema_migrations WHERE version = '1204_sourcing_quote_images_validate.sql';
