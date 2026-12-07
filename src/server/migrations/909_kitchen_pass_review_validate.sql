-- yuzu:no-transaction
-- 餐厅第 2 批的审查修正接 908：单独 VALIDATE 908 加的外键与约束（908 那一批先提交、放掉强锁）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验，不改数据。回滚：docs/rollback/909_kitchen_pass_review_validate.down.sql。
ALTER TABLE kitchen_tickets VALIDATE CONSTRAINT kitchen_tickets_device_id_fkey;
ALTER TABLE kitchen_tickets VALIDATE CONSTRAINT kitchen_tickets_device_check;
