-- yuzu:no-transaction
-- 1157_cs_reviews_v3.sql 的外键与 CHECK 校验。
-- 风险已知：VALIDATE 只取 SHARE UPDATE EXCLUSIVE 锁，不挡线上读写。
-- 回滚：docs/rollback/1158_cs_reviews_v3_validate.down.sql。

ALTER TABLE cs_review_cc_staff VALIDATE CONSTRAINT cs_review_cc_staff_review_id_fkey;
ALTER TABLE cs_review_cc_staff VALIDATE CONSTRAINT cs_review_cc_staff_staff_id_fkey;
ALTER TABLE cs_review_cc_staff VALIDATE CONSTRAINT cs_review_cc_staff_dept_key_check;
ALTER TABLE cs_review_events VALIDATE CONSTRAINT cs_review_events_kind_check;
ALTER TABLE cs_review_sends VALIDATE CONSTRAINT cs_review_sends_kind_check;
