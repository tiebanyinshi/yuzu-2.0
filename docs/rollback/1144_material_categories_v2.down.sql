-- 回滚 1144_material_categories_v2.sql（物品分类换成 12 个大类、122 个小类，docs/DEPT_ASSETS.md 第 2.1 节）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 恢复：1097 内置的 46 个小类；升级前改过的分类与归好的物料，照升级时记的审计（op = migrate）恢复。
-- 会丢掉：升级以后归到新小类的归类（文字分类留着，当没归类）、大类 01–12 下面新加的小类；13 起的大类不动。
-- 不动：已经换成 8 位的编码照旧用，旧编码还在 former_codes 里搜得到（旧版本按旧编码再编号也会跳过它们）；库存、单据、流水都不动。
BEGIN;
UPDATE materials m SET category_id = NULL, updated_at = now() FROM material_categories c WHERE c.id = m.category_id AND left(c.code, 2) BETWEEN '01' AND '12';
DELETE FROM material_categories WHERE left(code, 2) BETWEEN '01' AND '12';
INSERT INTO material_categories (code, major_name, name, manage_mode) VALUES
  ('0101', '食材类', '蔬菜类', 'consume'),
  ('0102', '食材类', '肉禽蛋类', 'consume'),
  ('0103', '食材类', '水产类', 'consume'),
  ('0104', '食材类', '粮油类', 'consume'),
  ('0105', '食材类', '调料类', 'consume'),
  ('0106', '食材类', '西点类', 'consume'),
  ('0107', '食材类', '水果类', 'consume'),
  ('0108', '食材类', '干果类', 'consume'),
  ('0109', '食材类', '饮品饮料类', 'consume'),
  ('0110', '食材类', '冷饮类', 'consume'),
  ('0111', '食材类', '干货类', 'consume'),
  ('0201', '日常消耗品', '洗护用品', 'consume'),
  ('0202', '日常消耗品', '一次性用品', 'consume'),
  ('0203', '日常消耗品', '护肤化妆品', 'consume'),
  ('0204', '日常消耗品', '纸制品', 'consume'),
  ('0205', '日常消耗品', '清洁用品', 'consume'),
  ('0206', '日常消耗品', '日常药品', 'consume'),
  ('0207', '日常消耗品', '赠品', 'consume'),
  ('0208', '日常消耗品', '其他消耗品', 'consume'),
  ('0301', '商品类', '香烟类', 'goods'),
  ('0302', '商品类', '白酒类', 'goods'),
  ('0303', '商品类', '红酒类', 'goods'),
  ('0304', '商品类', '洋酒类', 'goods'),
  ('0305', '商品类', '啤酒类', 'goods'),
  ('0306', '商品类', '服装类', 'goods'),
  ('0307', '商品类', '其他商品', 'goods'),
  ('0401', '布草类', '布草类', 'linen'),
  ('0402', '布草类', '浴服类', 'linen'),
  ('0501', '工装类', '工装类', 'durable'),
  ('0601', '工程物资', '工程材料', 'consume'),
  ('0602', '工程物资', '工程工具', 'durable'),
  ('0603', '工程物资', '灯具', 'consume'),
  ('0604', '工程物资', '其他工程物资', 'consume'),
  ('0701', '低值易耗品', '家具类', 'durable'),
  ('0702', '低值易耗品', '电器类', 'durable'),
  ('0703', '低值易耗品', '电子设备类', 'durable'),
  ('0704', '低值易耗品', '器皿用具类', 'durable'),
  ('0705', '低值易耗品', '厨房用具类', 'durable'),
  ('0706', '低值易耗品', '理疗设备类', 'durable'),
  ('0707', '低值易耗品', '装饰工艺品类', 'durable'),
  ('0708', '低值易耗品', '其他易耗品', 'durable'),
  ('0801', '办公用品', '办公用具类', 'consume'),
  ('0802', '办公用品', '宣传品', 'consume'),
  ('0901', '环境改造', '鲜花绿植类', 'consume'),
  ('0902', '环境改造', '绿化肥料类', 'consume'),
  ('0903', '环境改造', '其他环境改造消耗', 'consume');
-- 升级前门店改过、加过的照审计恢复（没有这条审计就是没改过）
INSERT INTO material_categories (code, major_name, name, definition, contents, manage_mode, active)
SELECT b.code, b.major_name, b.name, b.definition, b.contents, b.manage_mode, b.active
FROM (SELECT detail FROM audit_logs WHERE action = 'material_category_saved' AND detail->>'op' = 'migrate' AND detail->>'migration' = '1144' ORDER BY id DESC LIMIT 1) a
CROSS JOIN LATERAL jsonb_to_recordset(a.detail->'before') AS b (code text, major_name text, name text, definition text, contents text, manage_mode text, active boolean)
ON CONFLICT (code) DO UPDATE SET major_name = EXCLUDED.major_name, name = EXCLUDED.name, definition = EXCLUDED.definition, contents = EXCLUDED.contents,
  manage_mode = EXCLUDED.manage_mode, active = EXCLUDED.active;
UPDATE materials m SET category_id = c.id, category = c.major_name || '/' || c.name
FROM (SELECT detail FROM audit_logs WHERE action = 'material_category_saved' AND detail->>'op' = 'migrate' AND detail->>'migration' = '1144' ORDER BY id DESC LIMIT 1) a
CROSS JOIN LATERAL jsonb_to_recordset(a.detail->'released') AS r (code text, "materialIds" jsonb)
CROSS JOIN LATERAL jsonb_array_elements_text(r."materialIds") AS i (id)
JOIN material_categories c ON c.code = r.code
WHERE m.id = i.id::bigint;
COMMENT ON COLUMN material_categories.code IS '小类编码，四位数字，前两位是大类编码；新 SKU 的编码 = 它 + 六位流水号';
COMMENT ON COLUMN materials.former_codes IS '换过的旧编码：按旧编码照样搜得到，也不再发给别的物料';
DELETE FROM schema_migrations WHERE version = '1144_material_categories_v2.sql';
COMMIT;
