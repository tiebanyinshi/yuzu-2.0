-- yuzu:no-transaction
-- 1004_benefit_room_groups.sql 的 CHECK 校验（权益只有几十行）。
-- 风险已知：新列只在打客房房费的折扣项上填了两个名字，别的行为空，CHECK 成立。
-- 回滚：docs/rollback/1005_benefit_room_groups_validate.down.sql。

ALTER TABLE benefits VALIDATE CONSTRAINT benefits_discount_room_groups_check;
