-- yuzu:no-transaction
-- 接 874（团队套餐每人优惠价与预订总价确认单 第一期）：单独校验 874 加的四条 CHECK（不在事务里跑：874 先提交；都是刚加的列，校验不会失败）。
-- 已做过的再跑一遍什么也不做。风险已知：只校验约束，不改数据。回滚：docs/rollback/875_group_deal_price_validate.down.sql。
ALTER TABLE group_packages VALIDATE CONSTRAINT group_packages_deal_price_check;
ALTER TABLE group_bookings VALIDATE CONSTRAINT group_bookings_deal_price_check;
ALTER TABLE group_bookings VALIDATE CONSTRAINT group_bookings_min_count_check;
ALTER TABLE group_bookings VALIDATE CONSTRAINT group_bookings_extras_check;
