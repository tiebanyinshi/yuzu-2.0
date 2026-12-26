-- 部门档案跟着组织架构走，每个部门一个小仓（店主 2026-12-26「我需要的是每一个部门一个小仓，不是按现在的什么浴区，SPA之类的」，设计见 docs/DEPT_ORG.md）：
--   ① departments 加 org_key：对应组织架构里的哪个部门（公司那一行不算部门）。同名的直接对上，没有的新建；新建部门时小仓由 029 的触发器自动建；
--   ② 组织架构里新建部门、改名、调顺序，部门档案跟着变（触发器：页面、接口、以后的迁移加部门都算）；名称放宽到 40 个字，和组织架构一样长；
--   ③ 员工的「领料小仓」没设过的，设成自己岗位所在的部门；
--   ④ 系统自带的 6 个部门（浴区、保洁、SPA、水吧、前台、餐饮）不在组织架构里：小仓空着、没有没办完的单据和设置的停用，还在用的留着，
--      页面上标出来由店主处理。历史单据照旧挂在原来的部门上，一行不改。
-- 外键、CHECK 先 NOT VALID，1146 再 VALIDATE。
-- 风险已知：departments 只有几十行，加可空列不重写表；staff 只改没设领料小仓的和原来挂在停用部门上的；不动库存、单据、金额。
-- 回滚：先 docs/rollback/1146_dept_org_link_validate.down.sql，再 docs/rollback/1145_dept_org_link.down.sql。

ALTER TABLE departments ADD COLUMN org_key text;
ALTER TABLE departments ADD CONSTRAINT departments_org_key_fkey FOREIGN KEY (org_key) REFERENCES org_departments (key) NOT VALID;
CREATE UNIQUE INDEX departments_org_key_uq ON departments (org_key);
ALTER TABLE departments DROP CONSTRAINT departments_name_check;
ALTER TABLE departments ADD CONSTRAINT departments_name_check CHECK (char_length(name) BETWEEN 1 AND 40) NOT VALID;
COMMENT ON COLUMN departments.org_key IS '对应组织架构里的哪个部门（org_departments.key）：名称、顺序跟着它；为空的是不在组织架构里的（系统自带的旧部门、员工食堂这类单独的小仓）';

-- ───────────── ① 对上与新建 ─────────────
-- 不在组织架构里的排到后面：先全部往后挪 1000，对得上的在下一句换成组织架构里的顺序
-- 风险已知：整表改写，但 departments 只有几十行、只改显示顺序这一列；和下面几句在同一个事务里，中途失败整份退回
UPDATE departments SET sort_order = sort_order + 1000;
WITH pairs AS (
  SELECT DISTINCT ON (o.key) o.key, o.sort, d.id, h.id AS head_id
  FROM org_departments o JOIN departments d ON lower(btrim(d.name)) = lower(btrim(o.name))
    LEFT JOIN staff h ON h.id = o.head_staff_id AND h.active
  WHERE o.key <> 'company' ORDER BY o.key, d.active DESC, d.id
)
UPDATE departments d SET org_key = p.key, sort_order = p.sort, active = true, head_id = coalesce(d.head_id, p.head_id)
FROM pairs p WHERE p.id = d.id;
-- 组织架构里万一有两个同名的（页面与接口拦着，库里没有约束）：后一个带上键，不让升级停在这里
INSERT INTO departments (name, sort_order, org_key, head_id)
SELECT CASE WHEN o.nth = 1 AND NOT EXISTS (SELECT 1 FROM departments x WHERE x.name = o.name) THEN o.name ELSE left(o.name, 24) || '（' || o.key || '）' END, o.sort, o.key, h.id
FROM (SELECT key, left(btrim(name), 40) AS name, sort, head_staff_id, row_number() OVER (PARTITION BY lower(btrim(name)) ORDER BY sort, key) AS nth
      FROM org_departments WHERE key <> 'company') o
  LEFT JOIN staff h ON h.id = o.head_staff_id AND h.active
WHERE NOT EXISTS (SELECT 1 FROM departments x WHERE x.org_key = o.key)
ORDER BY o.sort, o.key;

-- ───────────── ② 以后跟着组织架构变 ─────────────
CREATE FUNCTION yuzu_org_department_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  dept_name text := left(btrim(NEW.name), 40);
BEGIN
  IF NEW.key = 'company' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    -- 已经有同名、还没对上的（删掉又重建、先在部门档案里建过）：接着用，小仓还是原来那个；主管不跟着改（主管能批单、看成本，在「部门档案」里定）
    UPDATE departments SET org_key = NEW.key, sort_order = NEW.sort, active = true
    WHERE name = dept_name AND org_key IS NULL;
    IF NOT FOUND THEN
      INSERT INTO departments (name, sort_order, org_key, head_id) VALUES (dept_name, NEW.sort, NEW.key, NEW.head_staff_id);
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.name IS DISTINCT FROM OLD.name THEN
    -- 新名称被一个不在组织架构里的旧部门占着：旧的那个让开，加「（旧）」与编号
    UPDATE departments SET name = left(name, 28) || '（旧' || id || '）' WHERE name = dept_name AND org_key IS NULL;
  END IF;
  UPDATE departments SET name = dept_name, sort_order = NEW.sort
  WHERE org_key = NEW.key AND (name, sort_order) IS DISTINCT FROM (dept_name, NEW.sort);
  RETURN NEW;
END $$;
CREATE TRIGGER org_departments_link AFTER INSERT OR UPDATE OF name, sort ON org_departments
  FOR EACH ROW EXECUTE FUNCTION yuzu_org_department_link();

-- ───────────── ③④ 旧部门与员工的领料小仓 ─────────────
DO $$
DECLARE
  d record;
  busy boolean;
BEGIN
  FOR d IN
    SELECT dep.id, w.id AS wh FROM departments dep JOIN warehouses w ON w.department_id = dep.id
    WHERE dep.org_key IS NULL AND dep.active AND dep.name IN ('浴区', '保洁', 'SPA', '水吧', '前台', '餐饮') ORDER BY dep.id
  LOOP
    busy := EXISTS (SELECT 1 FROM warehouse_stock WHERE warehouse_id = d.wh AND stock_milli > 0)
      OR EXISTS (SELECT 1 FROM inv_docs WHERE (warehouse_id = d.wh OR department_id = d.id)
                 AND (status IN ('draft', 'submitted', 'returned', 'awaiting_supplier')
                      OR (doc_type = 'issue' AND status = 'confirmed' AND warehouse_id IS NOT NULL AND dept_signed_at IS NULL)))
      OR EXISTS (SELECT 1 FROM purchase_requests WHERE (department_id = d.id OR petty_buyer_dept = d.id) AND status NOT IN ('rejected', 'cancelled', 'issued'))
      OR EXISTS (SELECT 1 FROM dept_returns WHERE department_id = d.id AND status = 'submitted')
      OR EXISTS (SELECT 1 FROM dept_inbounds WHERE department_id = d.id AND status = 'submitted')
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
      OR EXISTS (SELECT 1 FROM item_recipes WHERE warehouse_id = d.wh);
    CONTINUE WHEN busy;
    UPDATE staff s SET department_id = own.id
    FROM position_catalog pc JOIN departments own ON own.org_key = pc.department
    WHERE pc.key = s.position AND s.department_id = d.id;
    -- 还有在职的人挂着、又没有部门岗位可以对的：留给店主处理
    UPDATE departments SET active = false
    WHERE id = d.id AND NOT EXISTS (SELECT 1 FROM staff s WHERE s.department_id = d.id AND s.active);
  END LOOP;
END $$;
UPDATE staff s SET department_id = own.id
FROM position_catalog pc JOIN departments own ON own.org_key = pc.department
WHERE pc.key = s.position AND s.department_id IS NULL AND NOT s.system;
