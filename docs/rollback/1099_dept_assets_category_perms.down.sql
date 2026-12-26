-- 回滚 1099_dept_assets_category_perms.sql（物品分类与编码的权限、操作编号，docs/DEPT_ASSETS.md 第 3.1 节）。先停服务、先备份；先回滚 1100；只在回到这一版以前的版本时执行。
-- 撤掉的：岗位建议权限里 1099 加上的（外联部的「维护档案」只撤 1099 自己加的，门店原来就有的留着）；拆出来的两项在后台调整、个人微调里也一并去掉
--（旧版本不认这两项）。原来的 inventory.master 都还在，部门档案、物料档案照旧能维护。
-- 会丢掉：分类与 SKU 保存的操作编号、作废登记。分类表、SKU 归类与换过的编码留着（要撤见 1097 的回滚）。
BEGIN;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type IN ('material_category', 'material_save');
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type IN ('material_category', 'material_save');
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression
      FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ANY (ARRAY[''material_category''::text, ''material_save''::text]))', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;

-- 1099 给岗位加上的「维护档案」：照它自己的日志撤；拆出来的两项不论谁加的都去掉
CREATE TEMP TABLE yuzu_undo_1099 ON COMMIT DROP AS
SELECT s.position_key, s.permission FROM position_suggestions s
WHERE s.permission IN ('inventory.category', 'inventory.department')
   OR (s.permission = 'inventory.master' AND EXISTS (
         SELECT 1 FROM position_config_log l
         WHERE l.position_key = s.position_key AND l.action = 'suggestions' AND l.detail->>'note' LIKE '%（店主 2026-12-25，迁移 1099）' AND l.detail->'added' ? 'inventory.master'));
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', position_key,
       jsonb_build_object('added', '[]'::jsonb, 'removed', jsonb_agg(permission ORDER BY permission), 'note', '回滚迁移 1099')
FROM yuzu_undo_1099 GROUP BY position_key ORDER BY position_key COLLATE "C";
DELETE FROM position_suggestions s USING yuzu_undo_1099 u WHERE s.position_key = u.position_key AND s.permission = u.permission;

CREATE FUNCTION pg_temp.yuzu_unsplit_master(cfg jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE side text;
BEGIN
  IF cfg IS NULL OR jsonb_typeof(cfg) <> 'object' THEN RETURN cfg; END IF;
  FOREACH side IN ARRAY ARRAY['add', 'remove'] LOOP
    IF jsonb_typeof(cfg -> side) = 'array' THEN
      cfg := jsonb_set(cfg, ARRAY[side], (cfg -> side) - 'inventory.category' - 'inventory.department');
    END IF;
  END LOOP;
  RETURN cfg;
END $$;
UPDATE settings s SET value = (SELECT jsonb_object_agg(e.k, pg_temp.yuzu_unsplit_master(e.v)) FROM jsonb_each(s.value) AS e(k, v))
WHERE s.key IN ('role_permissions', 'position_permissions') AND jsonb_typeof(s.value) = 'object' AND s.value <> '{}'::jsonb
  AND (s.value::text LIKE '%"inventory.category"%' OR s.value::text LIKE '%"inventory.department"%');
UPDATE staff SET permission_adjust = pg_temp.yuzu_unsplit_master(permission_adjust)
WHERE permission_adjust::text LIKE '%"inventory.category"%' OR permission_adjust::text LIKE '%"inventory.department"%';
DROP FUNCTION pg_temp.yuzu_unsplit_master(jsonb);

DELETE FROM schema_migrations WHERE version = '1099_dept_assets_category_perms.sql';
COMMIT;
