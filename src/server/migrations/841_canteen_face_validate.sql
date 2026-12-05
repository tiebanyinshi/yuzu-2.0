-- yuzu:no-transaction
-- 8.3.87 接 840：单独 VALIDATE 840 在打卡记录上加的两条约束（840 那一批先提交、放掉强锁；校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验，不改数据。回滚：docs/rollback/841_canteen_face_validate.down.sql。
ALTER TABLE canteen_checkins VALIDATE CONSTRAINT canteen_checkins_method_check;
ALTER TABLE canteen_checkins VALIDATE CONSTRAINT canteen_checkins_face_score;
