-- yuzu:no-transaction
-- 8.3.84 接 838：单独 VALIDATE 838 在已有的表上加的约束与外键（838 那一批先提交、放掉强锁；校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验，不改数据。回滚：docs/rollback/839_oa_face_v2_validate.down.sql。
ALTER TABLE oa_face_enrollments VALIDATE CONSTRAINT oa_face_enrollments_consent_fkey;
ALTER TABLE oa_face_enrollments VALIDATE CONSTRAINT oa_face_enrollments_v2_consent;
ALTER TABLE oa_punches VALIDATE CONSTRAINT oa_punches_face_liveness_check;
ALTER TABLE oa_punches VALIDATE CONSTRAINT oa_punches_face_result_check;
