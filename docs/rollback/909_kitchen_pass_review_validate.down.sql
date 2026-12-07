-- 回滚 909_kitchen_pass_review_validate.sql（餐厅第 2 批的审查修正）：只校验过约束，不用撤（908 的回滚整条删掉）。先回滚它，再回滚 908。
DELETE FROM schema_migrations WHERE version = '909_kitchen_pass_review_validate.sql';
