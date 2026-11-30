-- 8.2.38 采购商城「按原单再提」（店主 2026-11-30）：不采购（被拒绝）、自己撤回的需求单，按原单再提不用重新填——
-- 原来的信息都带出来，只改或补齐资料，提成一张新单（不采购、撤回是终态，原单不动，027 的护栏照旧）。新单记下是从哪张原单再提的。
-- 终止了的申购（撤回并记「终止：」开头的原因）到此为止，不能按原单再提（服务端拦）。
-- 风险已知：只加一列可空的引用与它的部分索引；不改已有数据；回滚见 docs/rollback/776_request_reorder.down.sql。

ALTER TABLE purchase_requests ADD COLUMN reorder_of bigint REFERENCES purchase_requests (id);
CREATE INDEX purchase_requests_reorder_of_idx ON purchase_requests (reorder_of) WHERE reorder_of IS NOT NULL;
COMMENT ON COLUMN purchase_requests.reorder_of IS '按原单再提（迁移 776）：这张单是从哪张不采购 / 撤回的原单再提的；直接提的为空';
