-- yuzu:no-transaction
-- 数据管理中心直接发布（1177）：无事务校验放宽后的 board_state 约束（不堵读写）。
-- 回滚：docs/rollback/1178_board_direct_publish_validate.down.sql。

ALTER TABLE board_releases VALIDATE CONSTRAINT board_state;
