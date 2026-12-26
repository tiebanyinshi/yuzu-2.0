-- 物品分类换成门店《SKU 录入》表的 12 个大类、122 个小类（店主 2026-12-26「规则照这个表格规则来」「旧编码也换」，docs/DEPT_ASSETS.md 第 2.1、3.1 节）。
-- 原来内置的 46 个小类（1097）编码和新表一样是四位，意思却只有蔬菜一个对得上，所以整套换掉，不是只补缺的：
--   ① 编码在新表里、名称不一样的：换成新名称、大类、管法，旧的释义清空（那是旧分类的），停用的重新启用；
--   ② 编码不在新表里、大类两位在 01–12 的（门店自己加过的）：大类改成新名字、停用，要用再改名启用；13 起的大类不动；
--   ③ 归在 ①② 里的物料退回「没归类」：文字分类原样留着，页面按名称给出建议的新小类，核对以后再归、再换编码；
--   ④ 新表里有、现在没有的补上。
-- 新 SKU 的编码从小类四位加流水六位改成加流水四位（共 8 位），只在代码里改；这里不动任何物料的编码。
-- 管法是开发时定的默认（docs/PENDING_DECISIONS.md DA81，待确认），在「分类与编码」页能改。
-- 不加表、不加列、不加约束。库存、单据、流水一行不动。
-- 风险已知：只改分类表和物料的归类。③ 之前把改到的小类原样和退回的物料编号记进审计（material_category_saved，op = migrate），回滚照它恢复；
--   没归类的物料按「消耗」管，单独改过管法的不受影响。重跑一遍没有要改的，不再记。
-- 回滚：docs/rollback/1144_material_categories_v2.down.sql。

CREATE TEMP TABLE yuzu_categories_v2 (code text PRIMARY KEY, major_name text NOT NULL, name text NOT NULL, manage_mode text NOT NULL) ON COMMIT DROP;
INSERT INTO yuzu_categories_v2 (code, major_name, name, manage_mode) VALUES
  ('0101', '餐饮食材', '鲜蔬与鲜菌', 'consume'),
  ('0102', '餐饮食材', '鲜切及整果', 'consume'),
  ('0103', '餐饮食材', '畜肉及制品', 'consume'),
  ('0104', '餐饮食材', '禽蛋及制品', 'consume'),
  ('0105', '餐饮食材', '水产海鲜', 'consume'),
  ('0106', '餐饮食材', '粮谷及面食', 'consume'),
  ('0107', '餐饮食材', '豆制品', 'consume'),
  ('0108', '餐饮食材', '食用油脂', 'consume'),
  ('0109', '餐饮食材', '调味及酱料', 'consume'),
  ('0110', '餐饮食材', '干货及香料', 'consume'),
  ('0111', '餐饮食材', '乳品及烘焙原料', 'consume'),
  ('0112', '餐饮食材', '面包及甜点', 'consume'),
  ('0113', '餐饮食材', '速冻及预制食品', 'consume'),
  ('0114', '餐饮食材', '冰品及食用冰', 'consume'),
  ('0115', '餐饮食材', '自助零食及坚果', 'consume'),
  ('0201', '酒水饮料', '饮用水', 'consume'),
  ('0202', '酒水饮料', '茶叶及茶包', 'consume'),
  ('0203', '酒水饮料', '咖啡及可可', 'consume'),
  ('0204', '酒水饮料', '奶及植物饮品', 'consume'),
  ('0205', '酒水饮料', '果蔬汁及果饮', 'consume'),
  ('0206', '酒水饮料', '汽水及碳酸饮料', 'consume'),
  ('0207', '酒水饮料', '即饮茶及功能饮料', 'consume'),
  ('0208', '酒水饮料', '调饮原料及冲剂', 'consume'),
  ('0209', '酒水饮料', '啤酒及预调酒', 'goods'),
  ('0210', '酒水饮料', '葡萄酒及果酒', 'goods'),
  ('0211', '酒水饮料', '白酒及其他蒸馏酒', 'goods'),
  ('0212', '酒水饮料', '其他酿造酒及配制酒', 'goods'),
  ('0301', '零售商品', '包装零食及特产', 'goods'),
  ('0302', '零售商品', '烟草商品', 'goods'),
  ('0303', '零售商品', '泳装及泳具', 'goods'),
  ('0304', '零售商品', '服饰及配件', 'goods'),
  ('0305', '零售商品', '洗护及美容商品', 'goods'),
  ('0306', '零售商品', '文创及纪念品', 'goods'),
  ('0307', '零售商品', '儿童玩具及文体商品', 'goods'),
  ('0308', '零售商品', '旅行用品及数码配件', 'goods'),
  ('0401', '客用消耗品', '洗发及护发', 'consume'),
  ('0402', '客用消耗品', '沐浴及洁肤', 'consume'),
  ('0403', '客用消耗品', '护肤及美妆', 'consume'),
  ('0404', '客用消耗品', '口腔护理', 'consume'),
  ('0405', '客用消耗品', '剃须及梳理', 'consume'),
  ('0406', '客用消耗品', '一次性浴用及穿戴品', 'consume'),
  ('0407', '客用消耗品', '卫生纸品', 'consume'),
  ('0408', '客用消耗品', '女性及婴幼儿用品', 'consume'),
  ('0409', '客用消耗品', '客房及休息区备品', 'consume'),
  ('0410', '客用消耗品', '餐饮一次性用品', 'consume'),
  ('0411', '客用消耗品', '食品包装及保鲜', 'consume'),
  ('0412', '客用消耗品', '入场及随身用品', 'consume'),
  ('0413', '客用消耗品', '客用卫生防护', 'consume'),
  ('0501', '理疗项目耗材', '精油及基底油', 'consume'),
  ('0502', '理疗项目耗材', '按摩膏及乳霜', 'consume'),
  ('0503', '理疗项目耗材', '足浴及泡浴用料', 'consume'),
  ('0504', '理疗项目耗材', '搓澡及去角质用品', 'consume'),
  ('0505', '理疗项目耗材', '面部及身体护理', 'consume'),
  ('0506', '理疗项目耗材', '艾灸及温敷耗材', 'consume'),
  ('0507', '理疗项目耗材', '足部及手部护理', 'consume'),
  ('0508', '理疗项目耗材', '项目铺垫及隔离耗材', 'consume'),
  ('0509', '理疗项目耗材', '汗蒸及特色项目耗材', 'consume'),
  ('0601', '布草周转用品', '毛巾及面巾', 'linen'),
  ('0602', '布草周转用品', '浴巾', 'linen'),
  ('0603', '布草周转用品', '浴服及浴袍', 'linen'),
  ('0604', '布草周转用品', '客房及休息区床品', 'linen'),
  ('0605', '布草周转用品', '被芯及枕芯', 'linen'),
  ('0606', '布草周转用品', '理疗布草', 'linen'),
  ('0607', '布草周转用品', '地巾及软垫', 'linen'),
  ('0608', '布草周转用品', '餐饮布草', 'linen'),
  ('0609', '布草周转用品', '循环拖鞋', 'durable'),
  ('0610', '布草周转用品', '手牌及手环', 'durable'),
  ('0611', '布草周转用品', '周转袋及借用织物', 'linen'),
  ('0701', '清洁洗涤用品', '环境清洁剂', 'consume'),
  ('0702', '清洁洗涤用品', '卫浴及除垢用品', 'consume'),
  ('0703', '清洁洗涤用品', '厨房及餐具洗涤', 'consume'),
  ('0704', '清洁洗涤用品', '环境及器具消毒', 'consume'),
  ('0705', '清洁洗涤用品', '布草洗涤剂', 'consume'),
  ('0706', '清洁洗涤用品', '洗涤助剂', 'consume'),
  ('0707', '清洁洗涤用品', '垃圾收集耗材', 'consume'),
  ('0708', '清洁洗涤用品', '清洁耗材及替换件', 'consume'),
  ('0709', '清洁洗涤用品', '虫害防治用品', 'consume'),
  ('0801', '工程物资', '泡池水处理用料', 'consume'),
  ('0802', '工程物资', '水质检测耗材', 'consume'),
  ('0803', '工程物资', '过滤及净水耗材', 'consume'),
  ('0804', '工程物资', '给排水及卫浴配件', 'consume'),
  ('0805', '工程物资', '电气及照明配件', 'consume'),
  ('0806', '工程物资', '暖通及热水配件', 'consume'),
  ('0807', '工程物资', '泡池循环设备配件', 'consume'),
  ('0808', '工程物资', '桑拿及汗蒸房配件', 'consume'),
  ('0809', '工程物资', '柜锁及门禁配件', 'consume'),
  ('0810', '工程物资', '五金及维修材料', 'consume'),
  ('0811', '工程物资', '工程工具及仪表', 'durable'),
  ('0812', '工程物资', '消防及应急用品', 'durable'),
  ('0901', '运营器具及设备', '餐具及饮具', 'durable'),
  ('0902', '运营器具及设备', '厨房及备餐器具', 'durable'),
  ('0903', '运营器具及设备', '餐饮及制冷设备', 'durable'),
  ('0904', '运营器具及设备', '洗浴及更衣器具', 'durable'),
  ('0905', '运营器具及设备', '足疗及护理器具', 'durable'),
  ('0906', '运营器具及设备', '理疗及按摩设备', 'durable'),
  ('0907', '运营器具及设备', '清洁工具及容器', 'durable'),
  ('0908', '运营器具及设备', '清洁及洗涤设备', 'durable'),
  ('0909', '运营器具及设备', '客房及休息区电器', 'durable'),
  ('0910', '运营器具及设备', '家具及储物设施', 'durable'),
  ('0911', '运营器具及设备', '收银及信息设备', 'durable'),
  ('0912', '运营器具及设备', '通讯及安防设备', 'durable'),
  ('0913', '运营器具及设备', '棋牌及桌游用品', 'durable'),
  ('0914', '运营器具及设备', '影音及游戏设备', 'durable'),
  ('0915', '运营器具及设备', '儿童游乐用品', 'durable'),
  ('0916', '运营器具及设备', '运输及周转器具', 'durable'),
  ('0917', '运营器具及设备', '机房及公用设备', 'durable'),
  ('1001', '员工用品', '工装及制服', 'durable'),
  ('1002', '员工用品', '工作鞋及鞋靴', 'durable'),
  ('1003', '员工用品', '工装配饰及标识', 'durable'),
  ('1004', '员工用品', '劳动防护用品', 'consume'),
  ('1005', '员工用品', '员工生活用品', 'consume'),
  ('1101', '办公营销物资', '办公文具', 'consume'),
  ('1102', '办公营销物资', '纸张及打印耗材', 'consume'),
  ('1103', '办公营销物资', '业务单据及印刷品', 'consume'),
  ('1104', '办公营销物资', '卡券及制卡材料', 'consume'),
  ('1105', '办公营销物资', '宣传及展示物料', 'consume'),
  ('1106', '办公营销物资', '活动及礼品包装', 'consume'),
  ('1201', '环境装饰用品', '鲜花及绿植', 'consume'),
  ('1202', '环境装饰用品', '园艺养护用品', 'consume'),
  ('1203', '环境装饰用品', '环境香氛', 'consume'),
  ('1204', '环境装饰用品', '装饰及艺术陈设', 'durable'),
  ('1205', '环境装饰用品', '节庆及主题布置', 'consume');

-- 要换的：名称或大类和新表不一样的，和 01–12 大类下面新表里没有的
CREATE TEMP TABLE yuzu_categories_replaced ON COMMIT DROP AS
SELECT c.id, c.code, v.code IS NOT NULL AS listed
FROM material_categories c
LEFT JOIN yuzu_categories_v2 v ON v.code = c.code
WHERE (v.code IS NOT NULL AND (c.name <> v.name OR c.major_name <> v.major_name))
   OR (v.code IS NULL AND left(c.code, 2) BETWEEN '01' AND '12' AND c.active);

-- 有人改过分类表、或者已经有归好的物料，才记一条（新装的库没有）
INSERT INTO audit_logs (action, target_type, detail)
SELECT 'material_category_saved', 'material_category',
       jsonb_build_object(
         'op', 'migrate', 'migration', '1144',
         'categories', (SELECT count(*) FROM yuzu_categories_replaced),
         'materials', (SELECT count(*) FROM materials m JOIN yuzu_categories_replaced r ON r.id = m.category_id),
         'before', (SELECT jsonb_agg(jsonb_build_object('code', c.code, 'major_name', c.major_name, 'name', c.name, 'definition', c.definition, 'contents', c.contents,
                                                        'manage_mode', c.manage_mode, 'active', c.active) ORDER BY c.code)
                      FROM material_categories c JOIN yuzu_categories_replaced r ON r.id = c.id),
         'released', (SELECT coalesce(jsonb_agg(jsonb_build_object('code', g.code, 'materialIds', g.ids) ORDER BY g.code), '[]'::jsonb)
                        FROM (SELECT r.code, jsonb_agg(m.id ORDER BY m.id) AS ids
                                FROM materials m JOIN yuzu_categories_replaced r ON r.id = m.category_id GROUP BY r.code) AS g))
WHERE EXISTS (SELECT 1 FROM materials m JOIN yuzu_categories_replaced r ON r.id = m.category_id)
   OR EXISTS (SELECT 1 FROM material_categories c JOIN yuzu_categories_replaced r ON r.id = c.id WHERE c.version > 1 OR c.updated_by IS NOT NULL);

-- 风险已知：只清空「归到哪个小类」，文字分类、编码、管法、库存都不动；原来归在哪上面已经记下
UPDATE materials m SET category_id = NULL, updated_at = now()
FROM yuzu_categories_replaced r WHERE r.id = m.category_id;

-- 风险已知：分类表是设置，不是账；换之前的原样上面已经记下
UPDATE material_categories c
SET major_name = v.major_name, name = v.name, manage_mode = v.manage_mode, definition = '', contents = '', active = true,
    version = c.version + 1, updated_by = NULL, updated_at = now()
FROM yuzu_categories_replaced r JOIN yuzu_categories_v2 v ON v.code = r.code
WHERE r.id = c.id AND r.listed;

UPDATE material_categories c
SET major_name = v.major_name, active = false, version = c.version + 1, updated_by = NULL, updated_at = now()
FROM yuzu_categories_replaced r JOIN (SELECT DISTINCT left(code, 2) AS major, major_name FROM yuzu_categories_v2) v ON v.major = left(r.code, 2)
WHERE r.id = c.id AND NOT r.listed;

INSERT INTO material_categories (code, major_name, name, manage_mode)
SELECT code, major_name, name, manage_mode FROM yuzu_categories_v2 ORDER BY code
ON CONFLICT (code) DO NOTHING;

COMMENT ON COLUMN material_categories.code IS '小类编码，四位数字，前两位是大类编码；新 SKU 的编码 = 它 + 四位流水号，共 8 位（1144 之前是六位流水、共 10 位）';
COMMENT ON COLUMN materials.former_codes IS '换过的旧编码：按旧编码照样搜得到、导入也认得，不再发给别的物料';
