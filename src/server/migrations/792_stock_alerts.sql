-- 8.3.15 ERP V1.1 FR-09 库存预警按物料配置、FR-10 保质期提前天数按物料配置（店主 2026-12-02《ERP 模块开发需求文档 V1.1》）：
--   · materials.low_stock_remind_at：低库存的提醒时间，'HH:MM' = 每天这个时间提醒，空 = 实时（一低于下限就提醒）；下限照旧是 low_stock_milli
--   · materials.expiry_remind_days：保质期提前几天提醒，空 = 按全店默认（门店规则里的临期天数，默认 30）
--   · stock_alerts：预警记录。每分钟的自动任务发现总仓结存低于下限时记一条（物料、时间、当时库存、当时的下限、该提醒的时间），
--     回到下限以上（或去掉下限、停用、改成按需采购）自动解除（记下解除时间与当时库存）。同一样物料同时只有一条没解除的。
-- 风险已知：只加列（可空，CHECK 先 NOT VALID 再 VALIDATE）与一张新表，不改旧数据。
-- 回滚：docs/rollback/792_stock_alerts.down.sql。

ALTER TABLE materials ADD COLUMN low_stock_remind_at text;
ALTER TABLE materials ADD CONSTRAINT materials_low_stock_remind_at_ck CHECK (low_stock_remind_at IS NULL OR low_stock_remind_at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') NOT VALID;
ALTER TABLE materials VALIDATE CONSTRAINT materials_low_stock_remind_at_ck;
COMMENT ON COLUMN materials.low_stock_remind_at IS '低库存提醒时间（8.3.15 FR-09）：HH:MM = 每天这个时间提醒，空 = 实时';
ALTER TABLE materials ADD COLUMN expiry_remind_days integer;
ALTER TABLE materials ADD CONSTRAINT materials_expiry_remind_days_ck CHECK (expiry_remind_days IS NULL OR expiry_remind_days BETWEEN 1 AND 365) NOT VALID;
ALTER TABLE materials VALIDATE CONSTRAINT materials_expiry_remind_days_ck;
COMMENT ON COLUMN materials.expiry_remind_days IS '保质期提前几天提醒（8.3.15 FR-10）：空 = 按全店默认（门店规则的临期天数）';

CREATE TABLE stock_alerts (
  id                   bigserial PRIMARY KEY,
  material_id          bigint NOT NULL REFERENCES materials (id),
  raised_at            timestamptz NOT NULL DEFAULT now(),
  stock_milli          bigint NOT NULL,
  threshold_milli      bigint NOT NULL CHECK (threshold_milli >= 0),
  notify_at            timestamptz NOT NULL,
  resolved_at          timestamptz,
  resolved_stock_milli bigint,
  CHECK ((resolved_at IS NULL) = (resolved_stock_milli IS NULL))
);
CREATE INDEX stock_alerts_material_id_idx ON stock_alerts (material_id, raised_at DESC);
CREATE UNIQUE INDEX stock_alerts_open_uq ON stock_alerts (material_id) WHERE resolved_at IS NULL;
COMMENT ON TABLE stock_alerts IS '库存预警记录（8.3.15 FR-09）：总仓结存低于物料的低库存下限时记一条，回到下限以上自动解除；数量为千分之一库存单位';
COMMENT ON COLUMN stock_alerts.stock_milli IS '记预警时的总仓结存（千分之一库存单位）';
COMMENT ON COLUMN stock_alerts.threshold_milli IS '记预警时的低库存下限（千分之一库存单位）';
COMMENT ON COLUMN stock_alerts.notify_at IS '该提醒的时间：实时的等于记录时间，按每天固定时间的是之后第一个那个时间';
COMMENT ON COLUMN stock_alerts.resolved_at IS '回到下限以上（或不再需要预警）自动解除的时间；没解除为空';
COMMENT ON COLUMN stock_alerts.resolved_stock_milli IS '解除时的总仓结存（千分之一库存单位）';
