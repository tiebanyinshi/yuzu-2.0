-- 技师项目与提成 12.08 第 1 批（店主 2026-12-08 转《汤崎技师项目与提成系统同步需求汇总2》第 5 条，设计见 docs/TECH_COMMISSION_1208.md 第 4.4 节）：
--   扩钟（call_type = 'call'）的提成按「实际分钟 × 板块单价」算一个建议金额，后台「技师 → 扩钟提成」改金额、确认。
--   commission_call_reviews 只追加：同一条明细以最后一次（编号最大的）为准，看得到历次改动；不碰账单、钟单。
--   client_key 唯一：同一次确认原样重提拿回原来那一行，不重复记（不进 idempotency_keys / op_fences 的类型约束）。
-- 外键先 NOT VALID，971 再 VALIDATE；外键各建索引。
-- 风险已知：只建新表，不改现有数据；没有记录 = 全部待确认（按建议金额算）。
-- 回滚：先 docs/rollback/971_commission_call_reviews_validate.down.sql，再 docs/rollback/970_commission_call_reviews.down.sql。

CREATE TABLE commission_call_reviews (
  id                bigserial PRIMARY KEY,
  store_id          bigint NOT NULL DEFAULT yuzu_store(),
  bill_line_id      bigint NOT NULL,
  technician_id     bigint NOT NULL,
  suggested_amount  bigint NOT NULL,
  confirmed_amount  bigint NOT NULL,
  reason            text NOT NULL DEFAULT '',
  previous_id       bigint,
  client_key        uuid NOT NULL,
  created_by        bigint NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE commission_call_reviews ADD CONSTRAINT commission_call_reviews_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE commission_call_reviews ADD CONSTRAINT commission_call_reviews_bill_line_id_fkey FOREIGN KEY (bill_line_id) REFERENCES bill_lines (id) NOT VALID;
ALTER TABLE commission_call_reviews ADD CONSTRAINT commission_call_reviews_technician_id_fkey FOREIGN KEY (technician_id) REFERENCES technicians (id) NOT VALID;
ALTER TABLE commission_call_reviews ADD CONSTRAINT commission_call_reviews_previous_id_fkey FOREIGN KEY (previous_id) REFERENCES commission_call_reviews (id) NOT VALID;
ALTER TABLE commission_call_reviews ADD CONSTRAINT commission_call_reviews_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE commission_call_reviews ADD CONSTRAINT commission_call_reviews_amount_check CHECK (confirmed_amount >= 0 AND suggested_amount >= 0 AND confirmed_amount <= 10000000) NOT VALID;
ALTER TABLE commission_call_reviews ADD CONSTRAINT commission_call_reviews_reason_check CHECK (char_length(reason) <= 100) NOT VALID;
CREATE UNIQUE INDEX commission_call_reviews_client_key_uq ON commission_call_reviews (client_key);
CREATE INDEX commission_call_reviews_bill_line_id_fk_idx ON commission_call_reviews (bill_line_id, id);
CREATE INDEX commission_call_reviews_store_id_fk_idx ON commission_call_reviews (store_id);
CREATE INDEX commission_call_reviews_technician_id_fk_idx ON commission_call_reviews (technician_id);
CREATE INDEX commission_call_reviews_previous_id_fk_idx ON commission_call_reviews (previous_id) WHERE previous_id IS NOT NULL;
CREATE INDEX commission_call_reviews_created_by_fk_idx ON commission_call_reviews (created_by);

COMMENT ON TABLE commission_call_reviews IS '技师项目与提成 12.08：扩钟提成的确认（只追加，同一条明细以编号最大的为准）。金额列 suggested_amount / confirmed_amount 单位：分';
COMMENT ON COLUMN commission_call_reviews.suggested_amount IS '确认那一刻按规则算的建议金额（分，实际分钟 × 板块单价）';
COMMENT ON COLUMN commission_call_reviews.confirmed_amount IS '确认的提成金额（分）；报表与提成导出里这条扩钟按它算';
COMMENT ON COLUMN commission_call_reviews.previous_id IS '确认时页面看到的上一次确认（第一次为空）：期间别人确认过的拒绝';
COMMENT ON COLUMN commission_call_reviews.client_key IS '操作编号：同一次确认原样重提拿回这一行';
