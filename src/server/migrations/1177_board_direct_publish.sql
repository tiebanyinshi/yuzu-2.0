-- 数据管理中心去掉复核二审，改为预检后一步直接发布（店主 2026-12-28 拍板，见 docs/ERP.md、docs/PENDING_DECISIONS.md）。
-- 风险已知：放宽 board_releases.board_state CHECK 约束（先 NOT VALID，校验放在 1178_board_direct_publish_validate.sql）并更新表与列注释，不修改已有历史业务数据。
-- 回滚：先执行 docs/rollback/1178_board_direct_publish_validate.down.sql，再执行 docs/rollback/1177_board_direct_publish.down.sql。

ALTER TABLE board_releases DROP CONSTRAINT IF EXISTS board_state;
ALTER TABLE board_releases
  ADD CONSTRAINT board_state CHECK (
    (action IN ('submit', 'publish') AND target_id IS NULL AND actor_id = author_id) OR
    (action IN ('publish', 'reject', 'restore', 'withdraw') AND target_id IS NOT NULL AND target_id < id)
  ) NOT VALID;

COMMENT ON TABLE board_releases IS '数据管理中心单店单营业日发布与历史事件，按编号追加。预检后直接发布或回退产生新快照，兼容历史待复核记录，撤下保留历史';
COMMENT ON COLUMN board_releases.target_id IS '直接发布时为空；兼容处理历史待复核时指向原送审记录；回退与撤下指向历史发布版本';
COMMENT ON COLUMN board_releases.author_id IS '本份数据最初提交或发布人，回退与撤下不改变';
