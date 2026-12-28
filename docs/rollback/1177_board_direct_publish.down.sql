-- 回滚 1177_board_direct_publish.sql（数据管理中心去掉复核二审，docs/ERP.md）。
-- 先停服务、先备份；先回滚 1178_board_direct_publish_validate.down.sql；只在回到本版以前的版本时执行。
-- 若已产生直接发布（publish 且 target_id 为空）或本人发布/回退的记录，拒绝直接收紧约束以防破坏历史数据。

DO $$
BEGIN
  LOCK TABLE board_releases IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM schema_migrations WHERE version = '1178_board_direct_publish_validate.sql') THEN
    RAISE EXCEPTION '请先回退 1178_board_direct_publish_validate.sql';
  END IF;
  IF EXISTS (
    SELECT 1 FROM board_releases
    WHERE (action = 'publish' AND target_id IS NULL)
       OR (action IN ('publish', 'restore') AND actor_id = author_id)
  ) THEN
    RAISE EXCEPTION '已有直接发布或本人发布/回退的看板记录，禁止收紧约束，请保留表结构并先人工确认后再回退应用';
  END IF;
  ALTER TABLE board_releases DROP CONSTRAINT IF EXISTS board_state;
  ALTER TABLE board_releases
    ADD CONSTRAINT board_state CHECK (
      (action = 'submit' AND target_id IS NULL AND actor_id = author_id) OR
      (action IN ('publish', 'reject', 'restore', 'withdraw') AND target_id IS NOT NULL AND target_id < id AND (action IN ('reject', 'withdraw') OR actor_id <> author_id))
    );
  COMMENT ON TABLE board_releases IS '数据管理中心单店单营业日复核事件，按编号追加。发布或回退产生新快照，撤下保留历史';
  COMMENT ON COLUMN board_releases.target_id IS '发布与退回指向原送审记录，回退与撤下指向历史发布版本';
  COMMENT ON COLUMN board_releases.author_id IS '本份数据最初送审人，回退不改变';
  DELETE FROM schema_migrations WHERE version = '1177_board_direct_publish.sql';
END $$;
