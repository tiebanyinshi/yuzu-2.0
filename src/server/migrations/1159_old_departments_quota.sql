-- 旧部门归并修好，旧部门收掉（店主 2026-12-27「接着修旧部门归并」「浴区，前台这些其实可以去掉，浴区属于男女宾，前台属于前厅」「餐饮归餐饮部，水吧归娱乐部」，设计见 docs/DEPT_ORG.md 第 7 节）：
--   ① 系统每周一自动给每个在用部门发一份备用金额度公示（gf_quota_weeks，1052）。这张表指着部门、又不许删，1152 就把从来没用过的部门也当成用过了：
--      新部门占着位置，旧的归不过去；没用过的旧部门删不掉。改成和盘点提醒一样不算用过：删整个没用过的部门时，这几份公示一起删；
--      部门真用过备用金的，额度流水、单据照样指着它、拦得住，公示一份不少；
--   ② 自带的旧部门再收一次：没用过的删掉（领料小仓设成它的人先换到自己岗位的部门）；还有记录的，「前台」整个改成前厅部、「餐饮」改成餐饮部、「水吧」改成娱乐部，
--      做法同 1152 的 SPA（SPA 那次因为①没归成的，这次一起归到康美部）；
--   ③ 「浴区」分到男宾部、女宾部两个，以前的记录拆不开；要归到的部门自己也用过的，两边合不到一起：小仓空着、没有没办完的事的停用，
--      历史单据照旧写着原来的名称。还有货、有没办完的事的，和「保洁」（组织架构里没有对应的部门）留着，在「部门档案」里收。
-- 风险已知：禁改禁删照旧，只在 yuzu_drop_department 删整个没用过的部门时放行它自己的那几份公示；不动库存、单据、金额。
-- 回滚：docs/rollback/1159_old_departments_quota.down.sql。

CREATE FUNCTION yuzu_quota_week_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- 正在删的部门由 yuzu_drop_department 在事务里记下，做法同小仓的守卫（1152）
  IF TG_OP = 'DELETE' AND current_setting('yuzu.drop_department', true) IS NOT DISTINCT FROM OLD.department_id::text THEN RETURN OLD; END IF;
  RAISE EXCEPTION '% 为只追加记录，禁止 %', TG_TABLE_NAME, TG_OP USING ERRCODE = 'P0001';
END $$;
CREATE OR REPLACE TRIGGER gf_quota_weeks_append_only BEFORE UPDATE OR DELETE ON gf_quota_weeks FOR EACH ROW EXECUTE FUNCTION yuzu_quota_week_guard();

CREATE OR REPLACE FUNCTION yuzu_drop_department(dept bigint) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  -- 没有外键的两处：食堂设置、签批单里记的申请人所在部门（扣料记录、扣料规则由小仓的守卫查，1152）
  IF EXISTS (SELECT 1 FROM settings WHERE key = 'canteen' AND value -> 'departmentId' = to_jsonb(dept))
    OR EXISTS (SELECT 1 FROM gf_flows WHERE seat_snapshot -> 'homeDepartmentId' = to_jsonb(dept)) THEN
    RETURN false;
  END IF;
  -- 盘点提醒、每周的备用金额度公示是系统自己发的，不算用过
  DELETE FROM stock_count_reminders WHERE warehouse_id IN (SELECT id FROM warehouses WHERE department_id = dept);
  PERFORM set_config('yuzu.drop_department', dept::text, true);
  DELETE FROM gf_quota_weeks WHERE department_id = dept;
  DELETE FROM warehouses WHERE department_id = dept;
  PERFORM set_config('yuzu.drop_department', '', true);
  DELETE FROM departments WHERE id = dept;
  RETURN FOUND;
EXCEPTION WHEN foreign_key_violation THEN
  RETURN false;
END $$;

DO $$
DECLARE
  d record;
  busy boolean;
  funds boolean;
  target text;
BEGIN
  FOR d IN
    SELECT dep.id, dep.name, w.id AS wh FROM departments dep JOIN warehouses w ON w.department_id = dep.id
    WHERE dep.org_key IS NULL AND dep.name IN ('浴区', '保洁', 'SPA', '水吧', '前台', '餐饮')
      AND NOT EXISTS (SELECT 1 FROM settings WHERE key = 'canteen' AND value -> 'departmentId' = to_jsonb(dep.id)) ORDER BY dep.id
  LOOP
    -- 手上可能还有公司款的人不替他换部门（换部门前要先结清，同改员工账号）：保管着备用金、领过备用金或借过款的都算
    funds := EXISTS (SELECT 1 FROM staff s WHERE s.department_id = d.id
                     AND (EXISTS (SELECT 1 FROM petty_accounts p WHERE p.custodian_id = s.id)
                       OR EXISTS (SELECT 1 FROM petty_advances a WHERE a.handler_id = s.id AND a.status = 'active')
                       OR EXISTS (SELECT 1 FROM gf_advance_events e WHERE e.holder_id = s.id)));
    -- 没用过的删掉；删不掉时换部门这一步一起退回
    BEGIN
      IF NOT funds THEN
        UPDATE staff s SET department_id = own.id
        FROM position_catalog pc JOIN departments own ON own.org_key = pc.department AND own.active
        WHERE pc.key = s.position AND s.department_id = d.id;
      END IF;
      IF yuzu_drop_department(d.id) THEN CONTINUE; END IF;
      RAISE EXCEPTION '用过' USING ERRCODE = 'foreign_key_violation';
    EXCEPTION WHEN foreign_key_violation THEN NULL;
    END;
    -- 浴区分到两个部门、保洁在组织架构里没有对应的：没有可以整个改过去的，target 是空
    target := CASE d.name WHEN '前台' THEN 'front' WHEN '餐饮' THEN 'dining' WHEN '水吧' THEN 'ent' WHEN 'SPA' THEN 'kangmei' END;
    IF target IS NOT NULL AND yuzu_take_department(d.id, (SELECT id FROM departments WHERE org_key = target)) THEN CONTINUE; END IF;
    CONTINUE WHEN d.name = '保洁' OR funds;
    -- 还有货、还有没办完的事：和 1145 停用旧部门时同一份名单，加上在途的调拨、没入账的扣料、扣料规则里设的仓
    busy := EXISTS (SELECT 1 FROM warehouse_stock WHERE warehouse_id = d.wh AND stock_milli > 0)
      OR EXISTS (SELECT 1 FROM inv_docs WHERE (warehouse_id = d.wh OR department_id = d.id)
                 AND (status IN ('draft', 'submitted', 'returned', 'awaiting_supplier')
                      OR (doc_type = 'issue' AND status = 'confirmed' AND warehouse_id IS NOT NULL AND dept_signed_at IS NULL)))
      OR EXISTS (SELECT 1 FROM purchase_requests WHERE (department_id = d.id OR petty_buyer_dept = d.id) AND status NOT IN ('rejected', 'cancelled', 'issued'))
      OR EXISTS (SELECT 1 FROM dept_returns WHERE department_id = d.id AND status = 'submitted')
      OR EXISTS (SELECT 1 FROM dept_inbounds WHERE department_id = d.id AND status = 'submitted')
      OR EXISTS (SELECT 1 FROM stock_transfers WHERE d.wh IN (from_warehouse_id, to_warehouse_id) AND status = 'in_transit')
      OR EXISTS (SELECT 1 FROM stock_counts WHERE warehouse_id = d.wh AND status = 'open')
      OR EXISTS (SELECT 1 FROM asset_cards WHERE department_id = d.id AND status <> 'scrapped')
      OR EXISTS (SELECT 1 FROM virtual_assets WHERE department_id = d.id AND status NOT IN ('stopped', 'cancelled'))
      OR EXISTS (SELECT 1 FROM asset_scrap_requests WHERE department_id = d.id AND status = 'submitted')
      OR EXISTS (SELECT 1 FROM asset_stocktakes WHERE department_id = d.id AND status = 'open')
      OR EXISTS (SELECT 1 FROM approval_requests WHERE department_id = d.id AND status = 'pending')
      OR EXISTS (SELECT 1 FROM approval_rules WHERE department_id = d.id)
      OR EXISTS (SELECT 1 FROM expense_claims WHERE department_id = d.id AND status IN ('submitted', 'returned'))
      OR EXISTS (SELECT 1 FROM expense_budgets WHERE department_id = d.id)
      OR EXISTS (SELECT 1 FROM payment_requests WHERE department_id = d.id AND status IN ('submitted', 'returned', 'approved'))
      OR EXISTS (SELECT 1 FROM contracts WHERE department_id = d.id AND status NOT IN ('archived', 'terminated', 'voided'))
      OR EXISTS (SELECT 1 FROM petty_accounts WHERE department_id = d.id)
      OR EXISTS (SELECT 1 FROM petty_advances WHERE department_id = d.id AND status = 'active')
      OR EXISTS (SELECT 1 FROM gf_docs WHERE department_id = d.id)
      OR EXISTS (SELECT 1 FROM gf_role_members WHERE department_id = d.id)
      OR EXISTS (SELECT 1 FROM gf_dept_quotas WHERE department_id = d.id)
      OR EXISTS (SELECT 1 FROM canteen_employees WHERE department_id = d.id)
      OR EXISTS (SELECT 1 FROM coupon_templates WHERE gift_warehouse_id = d.wh)
      OR EXISTS (SELECT 1 FROM item_recipes WHERE warehouse_id = d.wh)
      OR EXISTS (SELECT 1 FROM stock_usage_events WHERE warehouse_id = d.wh AND state = 'pending')
      OR EXISTS (SELECT 1 FROM (SELECT value FROM settings WHERE key = 'stock_usage_rules' UNION ALL SELECT value FROM store_settings WHERE key = 'stock_usage_rules') r
                 WHERE to_jsonb(d.wh) IN (r.value -> 'saleWarehouseId', r.value -> 'recipeWarehouseId'));
    CONTINUE WHEN busy;
    UPDATE staff s SET department_id = own.id
    FROM position_catalog pc JOIN departments own ON own.org_key = pc.department AND own.active
    WHERE pc.key = s.position AND s.department_id = d.id;
    -- 还有在职的人挂着、又没有部门岗位可以对的：留给店主处理
    UPDATE departments SET active = false
    WHERE id = d.id AND NOT EXISTS (SELECT 1 FROM staff s WHERE s.department_id = d.id AND s.active);
  END LOOP;
END $$;
