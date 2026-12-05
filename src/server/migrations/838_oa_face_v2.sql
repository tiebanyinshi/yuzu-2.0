-- 8.3.84 人脸 2.0（店主 2026-12-05 选方案 B：自己服务器跑开源模型，docs/FACE_V2.md）：真实的人脸录入、刷脸比对与动作活体。
--   一、oa_face_consents：员工对人脸的单独同意 / 不同意 / 撤回（只追加）；录入要先有同意，撤回就停用录入、删特征与照片。
--   二、oa_face_features：录入照片算出的人脸特征（每张一条，AES-256-GCM 加密存，密钥 FACE_DATA_KEY 只在服务器 .env）；
--       照片在审核通过 30 天后删掉，之后只留特征；被退回、停用、换新的 30 天后连特征一起删（FV4、FV5）。
--   三、oa_face_challenges：一次摄像头采集（purpose：enroll 动态录入——按语音提示正脸、左右转头，服务端判活体与质量，挑三帧当录入照片；
--       punch 刷脸打卡——直接刷脸、不转头，几帧前后一致再比对；店主 2026-12-05），限时、只能用一次（一次打卡或一份录入）与服务端判定的结果。
--   四、oa_face_enrollments 加：v2（按新流程录的：有同意、有质量检查与特征；旧的 3 张照片没有，照旧只给人看，FV3 全员重录）、
--       quality（三张的质量与两两相似度）、consent_id（录入时依据的那一条同意）。
--   五、oa_punches 加：face_score（与录入特征的相似度）、face_liveness（pass / fail / none 没做活体）、face_detail（判定明细）；
--       face_result 加 mismatch：试运行（FV8「只记录不拦」）期间比对没通过照常打卡、记下来给人事看。
-- 约束、外键：已有的表先 NOT VALID，839（不在事务里）再 VALIDATE；改 face_result 的约束在当时的表达式上追加。
-- 风险已知：只加表、加列、放宽约束，不改旧数据；旧的录入 v2 = false，照旧能打卡（记「人脸待人工核对」），重录通过后被换下。
-- 回滚：docs/rollback/838_oa_face_v2.down.sql（先执行 839 的）。

-- ───────── 一、同意记录 ─────────
CREATE TABLE oa_face_consents (
  id           bigserial PRIMARY KEY,
  staff_id     bigint NOT NULL REFERENCES staff (id),
  kind         text NOT NULL CHECK (kind IN ('agree', 'decline', 'revoke')),
  version      text NOT NULL CHECK (char_length(version) BETWEEN 1 AND 40),
  text_sha256  text NOT NULL CHECK (text_sha256 ~ '^[0-9a-f]{64}$'),
  channel      text NOT NULL CHECK (channel IN ('web', 'staffmp')),
  ip           text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX oa_face_consents_staff_idx ON oa_face_consents (staff_id, id);
CREATE TRIGGER oa_face_consents_append_only BEFORE UPDATE OR DELETE ON oa_face_consents FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE oa_face_consents IS '人脸 2.0（8.3.84）：员工对处理人脸信息的单独同意、不同意（改用定位 + 自拍人工核对）、撤回，只追加；version 与 text_sha256 记下当时看到的那一版文字';

-- ───────── 二、人脸特征 ─────────
CREATE TABLE oa_face_features (
  id             bigserial PRIMARY KEY,
  enrollment_id  bigint NOT NULL REFERENCES oa_face_enrollments (id),
  staff_id       bigint NOT NULL REFERENCES staff (id),
  photo_no       smallint NOT NULL CHECK (photo_no BETWEEN 0 AND 2),
  model          text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 80),
  key_id         text NOT NULL CHECK (key_id ~ '^[0-9a-f]{16}$'),
  iv             bytea NOT NULL,
  tag            bytea NOT NULL,
  ciphertext     bytea NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (enrollment_id, photo_no)
);
CREATE INDEX oa_face_features_staff_idx ON oa_face_features (staff_id);
COMMENT ON COLUMN oa_face_features.key_id IS '加密用的是哪把密钥（密钥的指纹，不是外键；同 oa_payroll_files.key_id）';
COMMENT ON TABLE oa_face_features IS '人脸 2.0（8.3.84）：录入照片算出的人脸特征（128 维），AES-256-GCM 加密存（key_id 认密钥，密钥只在服务器 .env 的 FACE_DATA_KEY）；只在服务端比对用，任何接口都不返回';

-- ───────── 三、动作活体挑战 ─────────
CREATE TABLE oa_face_challenges (
  id              uuid PRIMARY KEY,
  staff_id        bigint NOT NULL REFERENCES staff (id),
  purpose         text NOT NULL DEFAULT 'punch' CHECK (purpose IN ('punch', 'enroll')),
  actions         text[] NOT NULL CHECK (cardinality(actions) BETWEEN 0 AND 4 AND actions <@ ARRAY['left', 'right']::text[]),
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  analyzed_at     timestamptz,
  face_result     text CHECK (face_result IN ('pass', 'pending', 'mismatch')),
  face_score      real,
  face_liveness   text CHECK (face_liveness IN ('pass', 'fail', 'none')),
  detail          jsonb,
  photo_id        bigint REFERENCES oa_attachments (id) ON DELETE SET NULL,
  used_at         timestamptz,
  punch_id        bigint REFERENCES oa_punches (id),
  enrollment_id   bigint REFERENCES oa_face_enrollments (id),
  CHECK ((analyzed_at IS NULL) = (face_result IS NULL)),
  CHECK ((used_at IS NULL) = (punch_id IS NULL AND enrollment_id IS NULL)),
  CHECK (punch_id IS NULL OR enrollment_id IS NULL),
  CHECK (used_at IS NULL OR analyzed_at IS NOT NULL)
);
CREATE INDEX oa_face_challenges_staff_idx ON oa_face_challenges (staff_id, created_at);
CREATE INDEX oa_face_challenges_photo_idx ON oa_face_challenges (photo_id);
CREATE UNIQUE INDEX oa_face_challenges_punch_idx ON oa_face_challenges (punch_id);
CREATE UNIQUE INDEX oa_face_challenges_enrollment_idx ON oa_face_challenges (enrollment_id);
COMMENT ON TABLE oa_face_challenges IS '人脸 2.0（8.3.84）：一次摄像头采集（enroll 动态录入要按提示转头、判活体；punch 刷脸打卡直接刷）与服务端判定结果；判定在事务外做，打卡、录入的事务里锁这一行、记上用在哪条打卡或哪份录入，只能用一次';
COMMENT ON COLUMN oa_face_challenges.face_score IS '开头正脸与本人录入特征的最高余弦相似度（0–1）';
COMMENT ON COLUMN oa_face_challenges.photo_id IS '刷脸打卡留给人事核对的那一帧（开头正脸，存成附件；打卡时挂到打卡上）；动态录入挑出的正面、向左、向右三帧的附件编号记在 detail.photoIds，提交录入时挂到录入上，其余帧算完就丢';

-- ───────── 四、录入 ─────────
ALTER TABLE oa_face_enrollments
  ADD COLUMN v2 boolean NOT NULL DEFAULT false,
  ADD COLUMN quality jsonb,
  ADD COLUMN consent_id bigint;
ALTER TABLE oa_face_enrollments
  ADD CONSTRAINT oa_face_enrollments_consent_fkey FOREIGN KEY (consent_id) REFERENCES oa_face_consents (id) NOT VALID,
  ADD CONSTRAINT oa_face_enrollments_v2_consent CHECK (NOT v2 OR consent_id IS NOT NULL) NOT VALID;
CREATE INDEX oa_face_enrollments_consent_idx ON oa_face_enrollments (consent_id);
COMMENT ON COLUMN oa_face_enrollments.v2 IS '按人脸 2.0 的流程录的（有同意、录入时做了质量检查、算了特征）；旧的为 false，打卡只能记待人工核对';
COMMENT ON COLUMN oa_face_enrollments.quality IS '三张照片的质量（清晰度、亮度、角度、问题）与两两相似度，给人事审核时看';

-- ───────── 五、打卡 ─────────
ALTER TABLE oa_punches
  ADD COLUMN face_score real,
  ADD COLUMN face_liveness text,
  ADD COLUMN face_detail jsonb;
ALTER TABLE oa_punches ADD CONSTRAINT oa_punches_face_liveness_check CHECK (face_liveness IN ('pass', 'fail', 'none')) NOT VALID;
COMMENT ON COLUMN oa_punches.face_score IS '人脸 2.0：自拍（或活体开头正脸）与本人录入特征的最高余弦相似度（0–1）；没比对为空';
COMMENT ON COLUMN oa_punches.face_liveness IS '人脸 2.0：动作活体 pass 通过 / fail 没通过 / none 没做（小程序旧版的单张自拍）；不要人脸的组为空';

DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'oa_punches'::regclass AND conname = 'oa_punches_face_result_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原 face_result 约束不存在'; END IF;
  ALTER TABLE oa_punches DROP CONSTRAINT oa_punches_face_result_check;
  EXECUTE format('ALTER TABLE oa_punches ADD CONSTRAINT oa_punches_face_result_check CHECK ((%s) OR face_result = ''mismatch'') NOT VALID', expression);
END $$;
