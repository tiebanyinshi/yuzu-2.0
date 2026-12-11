-- 品牌部电子菜单工作台需求（店主 2026-12-11，设计见 docs/EMENU_STUDIO_1211.md）：
-- 1. 后台「菜品图文」每道菜价格后面加「删除」：菜品表禁删行（121 的 emenu_dishes_no_delete），删菜只打标记——
--    记下删除时间与经办人，同时停用；删了的菜不再出现在「菜品图文」、版面的位置选择与英文对照表里，原来引用它的账单、点单照旧查得到。
-- 2. 后台「分类与版面」点页面预览里的图片裁切（拖动、放大、焦点）：每一页记下各个图片位置的裁切，平板照它画。
-- 只加列（常量默认值，不重写表）；外键与 CHECK 先 NOT VALID，673 再 VALIDATE；外键建索引。不加操作编号类型（删菜带菜的版本号，重复提交按「已经改过了」拒绝）。
-- 风险已知：不改现有数据；升级前的菜都没有删除标记、每页的裁切都是空对象（照旧用工作台里的裁切）。
-- 回滚：docs/rollback/672_emenu_dish_delete_crops.down.sql。

ALTER TABLE emenu_dishes ADD COLUMN deleted_at timestamptz;
ALTER TABLE emenu_dishes ADD COLUMN deleted_by bigint;
ALTER TABLE emenu_dishes ADD CONSTRAINT emenu_dishes_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE emenu_dishes ADD CONSTRAINT emenu_dishes_deleted_check CHECK ((deleted_at IS NULL) = (deleted_by IS NULL) AND (deleted_at IS NULL OR NOT active)) NOT VALID;
CREATE INDEX emenu_dishes_deleted_by_fk_idx ON emenu_dishes (deleted_by) WHERE deleted_by IS NOT NULL;
COMMENT ON COLUMN emenu_dishes.deleted_at IS '后台「菜品图文」删掉这道菜的时间（店主 2026-12-11）：删了的菜同时停用、从版面上撤下，不再出现在菜品列表里；行不删（账单、点单还引用它）。没删为空';
COMMENT ON COLUMN emenu_dishes.deleted_by IS '删掉这道菜的经办人（staff.id）；没删为空';

ALTER TABLE emenu_pages ADD COLUMN crops jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE emenu_pages ADD CONSTRAINT emenu_pages_crops_check CHECK (jsonb_typeof(crops) = 'object') NOT VALID;
COMMENT ON COLUMN emenu_pages.crops IS '这一页各个图片位置的裁切（店主 2026-12-11，后台「分类与版面」点图片裁切）：{"位置键": {"x": 焦点左右 0–100, "y": 焦点上下 0–100, "zoom": 放大 1–4}}；有的位置平板按它画（比工作台里这个位置的裁切优先），空对象照旧用工作台的';
