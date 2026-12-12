-- 回滚 679_cup_label_auto_validate.sql（水吧下单自动出杯贴）：VALIDATE 不用撤，只删登记（678 的回滚连表一起删）。先回滚它，再回滚 678。
DELETE FROM schema_migrations WHERE version = '679_cup_label_auto_validate.sql';
