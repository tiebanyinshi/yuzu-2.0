-- 设备报损申请（店主 2026-12-25 放行，设计见 docs/DEPT_ASSETS.md 第 4 节，DA12）：
--   ① asset_scrap_requests / asset_scrap_photos：部门说这件设备坏了、丢了，附原因和照片；批准后资产卡片才变「报废」，不同意的卡片不动；
--   ② 审批单能挂在它上面（approval_requests.doc_kind 加 asset_scrap，按「报损」的规则走）；
--   ③ 操作编号与「确认作废」加上 dept_asset（换保管人与位置、申请报损、撤回）。
-- 两处约束都读出当时的表达式再加，不照旧名单重建；外键、CHECK 先 NOT VALID，1107 再 VALIDATE；外键各建索引。
-- 风险已知：只加两张空表、放宽三条约束的取值范围，不改任何已有数据。
-- 回滚：先 docs/rollback/1107_asset_scrap_requests_validate.down.sql，再 docs/rollback/1106_asset_scrap_requests.down.sql。

CREATE TABLE asset_scrap_requests (
  id             bigserial PRIMARY KEY,
  request_no     text NOT NULL,
  asset_id       bigint NOT NULL,
  department_id  bigint NOT NULL,
  reason         text NOT NULL,
  status         text NOT NULL DEFAULT 'submitted',
  handle_note    text NOT NULL DEFAULT '',
  created_by     bigint NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  handled_by     bigint,
  handled_at     timestamptz,
  CONSTRAINT asset_scrap_requests_no_key UNIQUE (request_no)
);
ALTER TABLE asset_scrap_requests ADD CONSTRAINT asset_scrap_requests_asset_id_fkey FOREIGN KEY (asset_id) REFERENCES asset_cards (id) NOT VALID;
ALTER TABLE asset_scrap_requests ADD CONSTRAINT asset_scrap_requests_department_id_fkey FOREIGN KEY (department_id) REFERENCES departments (id) NOT VALID;
ALTER TABLE asset_scrap_requests ADD CONSTRAINT asset_scrap_requests_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE asset_scrap_requests ADD CONSTRAINT asset_scrap_requests_handled_by_fkey FOREIGN KEY (handled_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE asset_scrap_requests ADD CONSTRAINT asset_scrap_requests_text_check
  CHECK (char_length(btrim(reason)) BETWEEN 2 AND 200 AND char_length(handle_note) <= 200) NOT VALID;
ALTER TABLE asset_scrap_requests ADD CONSTRAINT asset_scrap_requests_status_check CHECK (status IN ('submitted', 'confirmed', 'returned', 'cancelled')) NOT VALID;
ALTER TABLE asset_scrap_requests ADD CONSTRAINT asset_scrap_requests_handled_check
  CHECK ((status = 'submitted') = (handled_by IS NULL) AND (handled_by IS NULL) = (handled_at IS NULL)) NOT VALID;
CREATE UNIQUE INDEX asset_scrap_requests_open_uq ON asset_scrap_requests (asset_id) WHERE status = 'submitted';
CREATE INDEX asset_scrap_requests_asset_id_idx ON asset_scrap_requests (asset_id);
CREATE INDEX asset_scrap_requests_department_id_idx ON asset_scrap_requests (department_id);
CREATE INDEX asset_scrap_requests_created_by_idx ON asset_scrap_requests (created_by);
CREATE INDEX asset_scrap_requests_handled_by_idx ON asset_scrap_requests (handled_by) WHERE handled_by IS NOT NULL;
COMMENT ON TABLE asset_scrap_requests IS '设备报损申请（docs/DEPT_ASSETS.md 第 4 节）：批准后资产卡片才变「报废」；一件设备同时只有一张在等审批。不能删';
COMMENT ON COLUMN asset_scrap_requests.status IS 'submitted 等审批 / confirmed 已批准、卡片已报废 / returned 不同意 / cancelled 部门撤回';
COMMENT ON COLUMN asset_scrap_requests.handle_note IS '不同意的原因';

CREATE TABLE asset_scrap_photos (
  request_id  bigint NOT NULL,
  image_id    bigint NOT NULL,
  PRIMARY KEY (request_id, image_id)
);
ALTER TABLE asset_scrap_photos ADD CONSTRAINT asset_scrap_photos_request_id_fkey FOREIGN KEY (request_id) REFERENCES asset_scrap_requests (id) NOT VALID;
ALTER TABLE asset_scrap_photos ADD CONSTRAINT asset_scrap_photos_image_id_fkey FOREIGN KEY (image_id) REFERENCES erp_images (id) NOT VALID;
CREATE INDEX asset_scrap_photos_image_id_idx ON asset_scrap_photos (image_id);
COMMENT ON TABLE asset_scrap_photos IS '设备报损申请的照片';

DO $$
DECLARE
  spec text[];
  expression text;
BEGIN
  FOREACH spec SLICE 1 IN ARRAY ARRAY[
    ['approval_requests', 'approval_requests_doc_kind_check', 'doc_kind', 'asset_scrap'],
    ['idempotency_keys', 'idempotency_keys_op_type_check', 'op_type', 'dept_asset'],
    ['op_fences', 'op_fences_op_type_check', 'op_type', 'dept_asset']
  ] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = spec[1]::regclass AND conname = spec[2];
    IF expression IS NULL THEN
      RAISE EXCEPTION '找不到 %.% 约束', spec[1], spec[2];
    END IF;
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', spec[1], spec[2]);
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR %I = %L) NOT VALID', spec[1], spec[2], expression, spec[3], spec[4]);
  END LOOP;
END $$;
