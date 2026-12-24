-- 部门资产 A 线第一步：分类与编码（店主 2026-12-25 DA3「财务维护分类表，采购建 SKU，库管只补条码和库位」，docs/DEPT_ASSETS.md 第 3.1 节）：
--   ① 「操作编号」与「确认作废」的业务类型加 material_category（分类的增改、导入、整批归类）、material_save（新增与修改 SKU）：
--      照 162、883 的写法读出当时的约束再 OR 上，不照旧名单重建；先 NOT VALID，1100 再校验；
--   ② 权限拆开：原来的「维护物料、供应商、部门档案」（inventory.master）收窄成「SKU 与供应商」，
--      物品分类（inventory.category）、部门档案（inventory.department）另成两项。
--      原来有 inventory.master 的——岗位的建议权限、后台按岗位与按旧角色的调整、个人微调——两项一并补上，不让谁少了能做的事；
--      原来特意去掉了 inventory.master 的，两项也一并去掉，不让谁多出来；
--      外联部负责人与员工补上 inventory.master，财务部负责人补上 inventory.category。每个改到的岗位记一条配置日志。
-- 不加表、不加列、不改物料与单据。
-- 风险已知：两条 CHECK 只放宽；岗位的已经有了的不重复加、不记日志，门店删掉了的岗位不加；后台调整与个人微调只在已经写着 inventory.master 的那一边加两项，别的不动。
-- 回滚：先 docs/rollback/1100_dept_assets_category_perms_validate.down.sql，再 docs/rollback/1099_dept_assets_category_perms.down.sql。

DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression
      FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NULL THEN
      RAISE EXCEPTION '找不到 %.%_op_type_check 约束', t, t;
    END IF;
    IF position('''material_category''' IN expression) = 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''material_category'', ''material_save'')) NOT VALID', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;

-- 岗位的建议权限：先记日志，再按日志加
WITH plan (position_key, permission) AS (
  SELECT s.position_key, p.permission
  FROM position_suggestions s CROSS JOIN (VALUES ('inventory.category'), ('inventory.department')) AS p (permission)
  WHERE s.permission = 'inventory.master'
  UNION
  SELECT c.key, v.permission
  FROM (VALUES ('outreach.lead', 'inventory.master'), ('outreach.staff', 'inventory.master'), ('finance.lead', 'inventory.category')) AS v (position_key, permission)
  JOIN position_catalog c ON c.key = v.position_key
)
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', p.position_key,
       jsonb_build_object('added', jsonb_agg(p.permission ORDER BY p.permission), 'removed', '[]'::jsonb,
                          'note', '物品分类、部门档案从「维护档案」里拆出来；外联部建 SKU，财务部负责人管分类（店主 2026-12-25，迁移 1099）')
FROM plan p
WHERE NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = p.position_key AND s.permission = p.permission)
GROUP BY p.position_key
ORDER BY p.position_key COLLATE "C";

INSERT INTO position_suggestions (position_key, permission)
SELECT l.position_key, a.permission
FROM position_config_log l CROSS JOIN LATERAL jsonb_array_elements_text(l.detail->'added') AS a (permission)
WHERE l.action = 'suggestions' AND l.detail->>'note' LIKE '%（店主 2026-12-25，迁移 1099）'
ON CONFLICT DO NOTHING;

-- 一份增减（{add, remove}）：哪一边写着 inventory.master，就在哪一边补上拆出来的两项
CREATE FUNCTION pg_temp.yuzu_split_master(cfg jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE side text; list jsonb; p text;
BEGIN
  IF cfg IS NULL OR jsonb_typeof(cfg) <> 'object' THEN RETURN cfg; END IF;
  FOREACH side IN ARRAY ARRAY['add', 'remove'] LOOP
    list := cfg -> side;
    IF jsonb_typeof(list) = 'array' AND list ? 'inventory.master' THEN
      FOREACH p IN ARRAY ARRAY['inventory.category', 'inventory.department'] LOOP
        IF NOT list ? p THEN list := list || to_jsonb(p); END IF;
      END LOOP;
      cfg := jsonb_set(cfg, ARRAY[side], list);
    END IF;
  END LOOP;
  RETURN cfg;
END $$;
UPDATE settings s SET value = (SELECT jsonb_object_agg(e.k, pg_temp.yuzu_split_master(e.v)) FROM jsonb_each(s.value) AS e(k, v))
WHERE s.key IN ('role_permissions', 'position_permissions') AND jsonb_typeof(s.value) = 'object' AND s.value <> '{}'::jsonb AND s.value::text LIKE '%"inventory.master"%';
UPDATE staff SET permission_adjust = pg_temp.yuzu_split_master(permission_adjust) WHERE permission_adjust::text LIKE '%"inventory.master"%';
DROP FUNCTION pg_temp.yuzu_split_master(jsonb);
