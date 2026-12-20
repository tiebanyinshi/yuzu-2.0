-- 对客按摩双 APK 实时钟房同步、提前预约与二次确认加钟（店主 2026-12-20 确认）：
--   guest_massage_orders 新增四列，不改既有数据与历史单据：
--   1) order_kind：'new'（首次整项下单，默认）/ 'extend'（二次确认加钟，按后台 70 分钟单双钟规则实时算价与增时）；
--   2) extend_mode：仅加钟单填写，'single'（加单钟）/ 'double'（加双钟）；
--   3) scheduled_at：对正在上钟或即将上班（≤10 分钟）的技师提前下单预约时的预计/约定开始时刻；
--   4) target_session_id：加钟单关联的原钟单外键（technician_sessions.id）。
-- 约束与外键先 NOT VALID（1037 不开事务 VALIDATE 并 CONCURRENTLY 建外键部分索引）。
-- 回滚：先 docs/rollback/1037_guest_massage_v2_validate.down.sql，再 docs/rollback/1036_guest_massage_v2.down.sql。

ALTER TABLE guest_massage_orders
  ADD COLUMN order_kind        text NOT NULL DEFAULT 'new',
  ADD COLUMN extend_mode       text,
  ADD COLUMN scheduled_at      timestamptz,
  ADD COLUMN target_session_id bigint;

ALTER TABLE guest_massage_orders
  ADD CONSTRAINT guest_massage_orders_target_session_id_fkey FOREIGN KEY (target_session_id) REFERENCES technician_sessions (id) NOT VALID;

ALTER TABLE guest_massage_orders
  ADD CONSTRAINT guest_massage_orders_order_kind_chk CHECK (order_kind IN ('new', 'extend')) NOT VALID;

ALTER TABLE guest_massage_orders
  ADD CONSTRAINT guest_massage_orders_extend_mode_chk
  CHECK (CASE WHEN order_kind = 'extend' THEN extend_mode IN ('single', 'double') AND target_session_id IS NOT NULL ELSE extend_mode IS NULL AND target_session_id IS NULL END) NOT VALID;

COMMENT ON COLUMN guest_massage_orders.order_kind IS '单据类型（2026-12-20）：new 首次整项目下单 / extend 二次确认加钟';
COMMENT ON COLUMN guest_massage_orders.extend_mode IS '加钟方式（2026-12-20）：single 加单钟 / double 加双钟（仅 order_kind = extend 时非空）';
COMMENT ON COLUMN guest_massage_orders.scheduled_at IS '提前预约时刻（2026-12-20）：预约在钟或下一班次技师时的预计/约定开始时间';
COMMENT ON COLUMN guest_massage_orders.target_session_id IS '加钟关联的原钟单编号（technician_sessions.id，仅 order_kind = extend 时非空）';
