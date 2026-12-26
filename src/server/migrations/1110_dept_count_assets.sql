-- 部门盘点里一起盘设备与虚拟资产（店主 2026-12-25 放行，docs/DEPT_ASSETS.md 第 5.2 节）：
--   ① stock_counts.with_assets：这次盘不盘设备和虚拟资产（默认每季度带上一次）；
--   ② stock_count_spots.virtual_spot：「软件、会员、账号」单独算一处，不和「没标位置」混；
--   ③ stock_count_assets：每件设备、每条虚拟资产这次盘的结果；找不到的设备由库管查（查到放在哪，或者确认丢了）；
--   ④ stock_count_reminders：到时候提醒主管，一个小仓一期只提醒一次。
-- 外键、CHECK 先 NOT VALID，1111 再 VALIDATE；外键各建索引。
-- 风险已知：两列都是带常量默认值的加列，不重写表；stock_count_spots 的唯一索引换成把虚拟资产那一处分开的，表是 1108 才建的、几乎没有数据。
-- 回滚：先 docs/rollback/1111_dept_count_assets_validate.down.sql，再 docs/rollback/1110_dept_count_assets.down.sql。

ALTER TABLE stock_counts ADD COLUMN with_assets boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN stock_counts.with_assets IS '这次一起盘设备（asset_cards）和虚拟资产（virtual_assets）';

ALTER TABLE stock_count_spots ADD COLUMN virtual_spot boolean NOT NULL DEFAULT false;
ALTER TABLE stock_count_spots ADD CONSTRAINT stock_count_spots_virtual_check CHECK (NOT virtual_spot OR place_id IS NULL) NOT VALID;
CREATE UNIQUE INDEX stock_count_spots_spot_uq ON stock_count_spots (count_id, (CASE WHEN virtual_spot THEN -1 ELSE coalesce(place_id, 0) END));
DROP INDEX stock_count_spots_place_uq;
COMMENT ON COLUMN stock_count_spots.virtual_spot IS '「软件、会员、账号」那一处；它没有位置';

CREATE TABLE stock_count_assets (
  id                bigserial PRIMARY KEY,
  count_id          bigint NOT NULL,
  asset_id          bigint,
  virtual_asset_id  bigint,
  state             text NOT NULL,
  place_id          bigint,
  note              text NOT NULL DEFAULT '',
  checked_by        bigint,
  checked_at        timestamptz,
  resolution        text,
  resolve_note      text NOT NULL DEFAULT '',
  resolved_by       bigint,
  resolved_at       timestamptz
);
ALTER TABLE stock_count_assets ADD CONSTRAINT stock_count_assets_count_id_fkey FOREIGN KEY (count_id) REFERENCES stock_counts (id) NOT VALID;
ALTER TABLE stock_count_assets ADD CONSTRAINT stock_count_assets_asset_id_fkey FOREIGN KEY (asset_id) REFERENCES asset_cards (id) NOT VALID;
ALTER TABLE stock_count_assets ADD CONSTRAINT stock_count_assets_virtual_asset_id_fkey FOREIGN KEY (virtual_asset_id) REFERENCES virtual_assets (id) NOT VALID;
ALTER TABLE stock_count_assets ADD CONSTRAINT stock_count_assets_place_id_fkey FOREIGN KEY (place_id) REFERENCES warehouse_places (id) NOT VALID;
ALTER TABLE stock_count_assets ADD CONSTRAINT stock_count_assets_checked_by_fkey FOREIGN KEY (checked_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE stock_count_assets ADD CONSTRAINT stock_count_assets_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE stock_count_assets ADD CONSTRAINT stock_count_assets_state_check CHECK (
  (asset_id IS NOT NULL AND virtual_asset_id IS NULL AND state IN ('here', 'missing', 'broken', 'left'))
  OR (asset_id IS NULL AND virtual_asset_id IS NOT NULL AND state IN ('here', 'unused', 'left'))) NOT VALID;
ALTER TABLE stock_count_assets ADD CONSTRAINT stock_count_assets_checked_check
  CHECK ((state = 'left') = (checked_by IS NULL) AND (checked_by IS NULL) = (checked_at IS NULL)) NOT VALID;
ALTER TABLE stock_count_assets ADD CONSTRAINT stock_count_assets_resolved_check
  CHECK ((resolution IS NULL) = (resolved_by IS NULL) AND (resolution IS NULL) = (resolved_at IS NULL) AND (resolution IS NULL OR (state = 'missing' AND resolution IN ('found', 'lost')))) NOT VALID;
ALTER TABLE stock_count_assets ADD CONSTRAINT stock_count_assets_text_check CHECK (char_length(note) <= 100 AND char_length(resolve_note) <= 200) NOT VALID;
CREATE UNIQUE INDEX stock_count_assets_asset_uq ON stock_count_assets (count_id, asset_id) WHERE asset_id IS NOT NULL;
CREATE UNIQUE INDEX stock_count_assets_virtual_uq ON stock_count_assets (count_id, virtual_asset_id) WHERE virtual_asset_id IS NOT NULL;
CREATE INDEX stock_count_assets_asset_id_idx ON stock_count_assets (asset_id) WHERE asset_id IS NOT NULL;
CREATE INDEX stock_count_assets_virtual_asset_id_idx ON stock_count_assets (virtual_asset_id) WHERE virtual_asset_id IS NOT NULL;
CREATE INDEX stock_count_assets_place_id_idx ON stock_count_assets (place_id) WHERE place_id IS NOT NULL;
CREATE INDEX stock_count_assets_checked_by_idx ON stock_count_assets (checked_by) WHERE checked_by IS NOT NULL;
CREATE INDEX stock_count_assets_resolved_by_idx ON stock_count_assets (resolved_by) WHERE resolved_by IS NOT NULL;
CREATE INDEX stock_count_assets_waiting_idx ON stock_count_assets (count_id) WHERE state = 'missing' AND resolution IS NULL;
COMMENT ON TABLE stock_count_assets IS '一次盘点里每件设备、每条虚拟资产的结果；提交以后只有「库管查得怎样」会变';
COMMENT ON COLUMN stock_count_assets.state IS '设备：here 在 / missing 找不到 / broken 坏了；虚拟资产：here 在用 / unused 不用了；left 这次没盘到';
COMMENT ON COLUMN stock_count_assets.place_id IS '盘的时候在哪个位置看到（或该在哪个位置）；空 = 没标位置';
COMMENT ON COLUMN stock_count_assets.resolution IS '找不到的设备库管查的结果：found 找到了 / lost 确认丢了；空 = 还在查';

CREATE TABLE stock_count_reminders (
  warehouse_id  bigint NOT NULL,
  kind          text NOT NULL,
  period        date NOT NULL,
  sent_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (warehouse_id, kind, period)
);
ALTER TABLE stock_count_reminders ADD CONSTRAINT stock_count_reminders_warehouse_id_fkey FOREIGN KEY (warehouse_id) REFERENCES warehouses (id) NOT VALID;
ALTER TABLE stock_count_reminders ADD CONSTRAINT stock_count_reminders_kind_check CHECK (kind IN ('stock', 'assets')) NOT VALID;
COMMENT ON TABLE stock_count_reminders IS '到时候提醒部门主管盘点：一个小仓、一期只提醒一次';
COMMENT ON COLUMN stock_count_reminders.period IS '哪一期：存货是那个月 1 号，设备和虚拟资产是那一期开始的那个月 1 号';
