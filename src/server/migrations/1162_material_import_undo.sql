-- 「SKU 物料信息导入」的全部覆盖能退回（店主 2026-12-27「这里的全部覆盖太危险了，能不能加一个退回上一个版本或回撤的功能」，
-- docs/ERP_V11.md 第 4.8 节，docs/PENDING_DECISIONS.md ES85–ES91）。
--   · material_import_snapshots：每次全部覆盖留一份底——按表更新、真有变化的物料改之前与改之后的资料，和这次停用了哪几样；
--     这次新建的不用记（materials.import_id 就是哪一次导入建的）。以前的全部覆盖没有底，退不了；
--   · material_import_reverts：哪次导入被退回了、谁、几点、退了什么；一次导入只能退一次。
-- 外键、CHECK 先 NOT VALID，1163 再 VALIDATE；外键建索引。
-- 风险已知：只建两张空表，不改任何已有数据。
-- 回滚：先 docs/rollback/1163_material_import_undo_validate.down.sql，再 docs/rollback/1162_material_import_undo.down.sql。

CREATE TABLE material_import_snapshots (
  import_id        bigint PRIMARY KEY,
  before_rows      jsonb NOT NULL,
  after_rows       jsonb NOT NULL,
  deactivated_ids  bigint[] NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE material_import_snapshots ADD CONSTRAINT material_import_snapshots_import_id_fkey FOREIGN KEY (import_id) REFERENCES erp_imports (id) NOT VALID;
ALTER TABLE material_import_snapshots ADD CONSTRAINT material_import_snapshots_rows_check
  CHECK (jsonb_typeof(before_rows) = 'array' AND jsonb_typeof(after_rows) = 'array' AND jsonb_array_length(before_rows) = jsonb_array_length(after_rows)) NOT VALID;
CREATE TRIGGER material_import_snapshots_append_only BEFORE UPDATE OR DELETE ON material_import_snapshots
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();

COMMENT ON TABLE material_import_snapshots IS '物料「全部覆盖」导入留的底（店主 2026-12-27，docs/ERP_V11.md 第 4.8 节）：退回时照它改回去；只追加。里面的参考价单位分、数量千分之一';
COMMENT ON COLUMN material_import_snapshots.before_rows IS '按表更新、真有变化的物料，改之前的资料（每样一个对象，带物料编号 id；参考价 refPriceCents 单位分）';
COMMENT ON COLUMN material_import_snapshots.after_rows IS '同上，这次导入改完的样子，和 before_rows 一一对应；退回时和现在的资料比，后来又改过的不动';
COMMENT ON COLUMN material_import_snapshots.deactivated_ids IS '表里没有、这次停用的物料编号';

CREATE TABLE material_import_reverts (
  id          bigserial PRIMARY KEY,
  import_id   bigint NOT NULL,
  result      jsonb NOT NULL,
  created_by  bigint NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE material_import_reverts ADD CONSTRAINT material_import_reverts_import_id_fkey FOREIGN KEY (import_id) REFERENCES material_import_snapshots (import_id) NOT VALID;
ALTER TABLE material_import_reverts ADD CONSTRAINT material_import_reverts_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
CREATE UNIQUE INDEX material_import_reverts_import_id_key ON material_import_reverts (import_id);
CREATE INDEX material_import_reverts_created_by_fk_idx ON material_import_reverts (created_by);
CREATE TRIGGER material_import_reverts_append_only BEFORE UPDATE OR DELETE ON material_import_reverts
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();

COMMENT ON TABLE material_import_reverts IS '哪次「全部覆盖」被退回了（店主 2026-12-27，docs/ERP_V11.md 第 4.8 节）：谁、几点、退了什么；一次导入只能退一次，只追加。没有金额列';
COMMENT ON COLUMN material_import_reverts.result IS '退回的结果：恢复启用、改回原样、停用了几样，没退的是哪几样、为什么';
