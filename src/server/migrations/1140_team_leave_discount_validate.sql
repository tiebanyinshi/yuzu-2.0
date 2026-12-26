-- yuzu:no-transaction
-- 接 1139：新表的外键、CHECK 与自动折扣规则的约束单独 VALIDATE（团员结账打会员折扣，CX104）。重复执行不报错、不多改。
-- 风险已知：只校验约束，不改数据；新表是空的，规则约束只放宽，VALIDATE 不会失败；VALIDATE 不挡读写。
-- 回滚：docs/rollback/1140_team_leave_discount_validate.down.sql。
ALTER TABLE team_leave_discounts VALIDATE CONSTRAINT team_leave_discounts_visit_id_fkey;
ALTER TABLE team_leave_discounts VALIDATE CONSTRAINT team_leave_discounts_store_id_fkey;
ALTER TABLE team_leave_discounts VALIDATE CONSTRAINT team_leave_discounts_member_id_fkey;
ALTER TABLE team_leave_discounts VALIDATE CONSTRAINT team_leave_discounts_benefit_id_fkey;
ALTER TABLE team_leave_discounts VALIDATE CONSTRAINT team_leave_discounts_created_by_fkey;
ALTER TABLE team_leave_discounts VALIDATE CONSTRAINT team_leave_discounts_amount_check;
ALTER TABLE team_leave_discounts VALIDATE CONSTRAINT team_leave_discounts_lines_check;
ALTER TABLE team_leave_discounts VALIDATE CONSTRAINT team_leave_discounts_ticket_check;
ALTER TABLE team_leave_discounts VALIDATE CONSTRAINT team_leave_discounts_ref_check;
ALTER TABLE bill_line_discounts VALIDATE CONSTRAINT bill_line_discounts_rule_check;
