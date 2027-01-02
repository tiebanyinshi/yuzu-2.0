-- 回滚 1206_emenu_buffet_drinks_validate.sql（平板免密选区点单与酒水另收费）：VALIDATE 不用撤，只删索引与登记。先回滚它，再回滚 1205。
DROP INDEX IF EXISTS kitchen_items_buffet_session_idx;
DELETE FROM schema_migrations WHERE version = '1206_emenu_buffet_drinks_validate.sql';
