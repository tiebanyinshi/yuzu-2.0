-- yuzu:no-transaction
-- 987_space_delete.sql 的外键与 CHECK 校验（新列都是空的，校验不会失败）。
-- 风险已知：新加的两列没有旧数据，VALIDATE 不会失败。
-- 回滚：docs/rollback/988_space_delete_validate.down.sql。

ALTER TABLE spaces VALIDATE CONSTRAINT spaces_deleted_by_fkey;
ALTER TABLE spaces VALIDATE CONSTRAINT spaces_deleted_check;
ALTER TABLE room_categories VALIDATE CONSTRAINT room_categories_deleted_by_fkey;
ALTER TABLE room_categories VALIDATE CONSTRAINT room_categories_deleted_check;
