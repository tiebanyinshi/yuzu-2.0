-- yuzu:no-transaction
-- 672_emenu_dish_delete_crops.sql 的外键与 CHECK 校验：升级前的菜都没有删除标记，每页的裁切都是默认的空对象。
-- 风险已知：只核对约束，菜与页都是几百行以内。
-- 回滚：docs/rollback/673_emenu_dish_delete_crops_validate.down.sql。

ALTER TABLE emenu_dishes VALIDATE CONSTRAINT emenu_dishes_deleted_by_fkey;
ALTER TABLE emenu_dishes VALIDATE CONSTRAINT emenu_dishes_deleted_check;
ALTER TABLE emenu_pages VALIDATE CONSTRAINT emenu_pages_crops_check;
