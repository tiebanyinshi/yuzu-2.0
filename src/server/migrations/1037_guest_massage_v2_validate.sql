-- yuzu:no-transaction
-- 1036_guest_massage_v2.sql 的外键与 CHECK 约束核验（不开事务），并 CONCURRENTLY 建 target_session_id 外键部分索引。
-- 风险已知：已有行 order_kind 默认为 'new'、其余三列为 NULL，VALIDATE 不会失败；部分索引仅覆盖 target_session_id IS NOT NULL 行。
-- 回滚：docs/rollback/1037_guest_massage_v2_validate.down.sql。

ALTER TABLE guest_massage_orders VALIDATE CONSTRAINT guest_massage_orders_target_session_id_fkey;
ALTER TABLE guest_massage_orders VALIDATE CONSTRAINT guest_massage_orders_order_kind_chk;
ALTER TABLE guest_massage_orders VALIDATE CONSTRAINT guest_massage_orders_extend_mode_chk;

CREATE INDEX CONCURRENTLY IF NOT EXISTS guest_massage_orders_target_session_id_fk_idx
  ON guest_massage_orders (target_session_id) WHERE target_session_id IS NOT NULL;
