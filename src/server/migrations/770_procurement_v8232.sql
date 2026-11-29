-- 8.2.32 采购链路第一批（店主 2026-11-29《yuzu ERP 采购链路优化 · 开发需求文档》R1，设计见 docs/V8232_PROCUREMENT.md 第 3.1 节）：
-- 部门领料单的来源——需求单核库领用 / 采购到货后补发 / 库管手工开的，来源需求单、需求行与收货单。
-- 风险已知：只加一张只追加的表，不改已有单据；升级时按核库结果与 8.2.6 发配记录补记来源（只插入）；回滚见 docs/rollback/770_procurement_v8232.down.sql。

CREATE TABLE inv_issue_sources (
  inv_doc_id      bigint PRIMARY KEY REFERENCES inv_docs (id),
  source_type     text NOT NULL CHECK (source_type IN ('stock_check', 'arrival_reissue', 'manual')),
  request_id      bigint REFERENCES purchase_requests (id),
  request_line_id bigint REFERENCES purchase_request_lines (id),
  receipt_doc_id  bigint REFERENCES inv_docs (id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inv_issue_sources_manual_check CHECK (source_type <> 'manual' OR (request_id IS NULL AND request_line_id IS NULL AND receipt_doc_id IS NULL)),
  CONSTRAINT inv_issue_sources_request_check CHECK (source_type = 'manual' OR request_id IS NOT NULL),
  CONSTRAINT inv_issue_sources_arrival_check CHECK (source_type <> 'arrival_reissue' OR (request_line_id IS NOT NULL AND receipt_doc_id IS NOT NULL))
);
CREATE INDEX inv_issue_sources_request_id_fk_idx ON inv_issue_sources (request_id);
CREATE INDEX inv_issue_sources_request_line_id_fk_idx ON inv_issue_sources (request_line_id);
CREATE INDEX inv_issue_sources_receipt_doc_id_fk_idx ON inv_issue_sources (receipt_doc_id);
COMMENT ON TABLE inv_issue_sources IS '部门领料单的来源（8.2.32 R1）：stock_check 需求单从总仓原有库存发、arrival_reissue 采购到货后补发、manual 库管手工开；一张领料单一行，只追加。没有这一行的老领料单按 manual 看';
COMMENT ON COLUMN inv_issue_sources.request_line_id IS '来源需求行（核库领用一张单可能对应几行，为空；逐行的在 request_line_issues）';
COMMENT ON COLUMN inv_issue_sources.receipt_doc_id IS '来源收货单（只有到货补发有）：从收货单进来的记那一张，别的入口记这一行采购单最后一张生效的收货单';

-- 只追加：已经记下的来源不改不删（领料单冲销照旧走领料单自己的冲销）
CREATE FUNCTION yuzu_inv_issue_sources_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '领料单的来源只追加，不能修改或删除' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER inv_issue_sources_append_only BEFORE UPDATE OR DELETE ON inv_issue_sources
  FOR EACH ROW EXECUTE FUNCTION yuzu_inv_issue_sources_guard();

-- 补记：核库开的领料单（核库领用、替代同意）
INSERT INTO inv_issue_sources (inv_doc_id, source_type, request_id, created_at)
SELECT DISTINCT ON (s.inv_doc_id) s.inv_doc_id, 'stock_check', s.request_id, d.created_at
FROM request_line_stock s JOIN inv_docs d ON d.id = s.inv_doc_id
WHERE s.inv_doc_id IS NOT NULL AND d.doc_type = 'issue'
ORDER BY s.inv_doc_id, s.request_line_id
ON CONFLICT (inv_doc_id) DO NOTHING;

-- 补记：8.2.6 发配记录里的补发。arrival 记到货补发（收货单取那一行采购单在补发以前最后一张生效的收货单；找不到的按 stock_check 记），stock 记从原有库存发
INSERT INTO inv_issue_sources (inv_doc_id, source_type, request_id, request_line_id, receipt_doc_id, created_at)
SELECT DISTINCT ON (i.inv_doc_id) i.inv_doc_id,
       CASE WHEN i.kind = 'arrival' AND rk.id IS NOT NULL THEN 'arrival_reissue' ELSE 'stock_check' END,
       i.request_id,
       CASE WHEN i.kind = 'arrival' AND rk.id IS NOT NULL THEN i.request_line_id END,
       CASE WHEN i.kind = 'arrival' THEN rk.id END,
       i.created_at
FROM request_line_issues i JOIN inv_docs d ON d.id = i.inv_doc_id
LEFT JOIN LATERAL (
  SELECT dd.id FROM purchase_order_line_requests x JOIN inv_doc_lines dl ON dl.po_line_id = x.po_line_id JOIN inv_docs dd ON dd.id = dl.doc_id
  WHERE x.request_line_id = i.request_line_id AND dd.doc_type = 'receipt' AND dd.status = 'confirmed'
    AND dd.confirmed_at IS NOT NULL AND dd.confirmed_at <= i.created_at
  ORDER BY dd.confirmed_at DESC, dd.id DESC LIMIT 1
) rk ON true
WHERE d.doc_type = 'issue'
ORDER BY i.inv_doc_id, i.request_line_id
ON CONFLICT (inv_doc_id) DO NOTHING;
