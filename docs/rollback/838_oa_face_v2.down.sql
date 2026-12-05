-- 回滚 838_oa_face_v2.sql（8.3.83 人脸 2.0；先执行 839_oa_face_v2_validate.down.sql）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：人脸特征、同意记录、活体挑战；打卡上的比对分数、活体结果与明细。按新流程录的人脸照片还在（旧版照旧只给人看）。
-- 有记成 mismatch（试运行期间对不上）的打卡时中止：旧版的约束不认它，要先由人事核对后决定怎么改。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM oa_punches WHERE face_result = 'mismatch') THEN
    RAISE EXCEPTION '已有记成「人脸对不上」的打卡，不能回滚到没有这个结果的版本';
  END IF;
END $$;
DROP TABLE oa_face_challenges;
DROP TABLE oa_face_features;
ALTER TABLE oa_face_enrollments DROP CONSTRAINT oa_face_enrollments_v2_consent, DROP CONSTRAINT oa_face_enrollments_consent_fkey;
DROP INDEX oa_face_enrollments_consent_idx;
ALTER TABLE oa_face_enrollments DROP COLUMN v2, DROP COLUMN quality, DROP COLUMN consent_id;
DROP TABLE oa_face_consents;
ALTER TABLE oa_punches DROP CONSTRAINT oa_punches_face_liveness_check;
ALTER TABLE oa_punches DROP COLUMN face_score, DROP COLUMN face_liveness, DROP COLUMN face_detail;
ALTER TABLE oa_punches DROP CONSTRAINT oa_punches_face_result_check;
ALTER TABLE oa_punches ADD CONSTRAINT oa_punches_face_result_check CHECK (face_result IN ('pass', 'pending'));
DELETE FROM schema_migrations WHERE version = '838_oa_face_v2.sql';
COMMIT;
