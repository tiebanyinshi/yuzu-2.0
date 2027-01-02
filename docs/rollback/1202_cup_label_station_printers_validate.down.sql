-- 回滚 1202_cup_label_station_printers_validate.sql（水吧杯贴按档口分机）：VALIDATE 不用撤，只删登记。先回滚它，再回滚 1201。
DELETE FROM schema_migrations WHERE version = '1202_cup_label_station_printers_validate.sql';
