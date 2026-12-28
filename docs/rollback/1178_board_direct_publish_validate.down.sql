-- 回滚 1178_board_direct_publish_validate.sql：校验不更改内容，先回滚本项，再处理 1177_board_direct_publish.down.sql。
DELETE FROM schema_migrations WHERE version = '1178_board_direct_publish_validate.sql';
