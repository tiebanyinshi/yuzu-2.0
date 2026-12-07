-- 1206-03 价目与套餐配置简化（店主 2026-12-06《1206 需求》第 3 条：「门票」里配置清晰，其他地方关于门票配置就不要重复操作了；RE03）：
-- 门票、夜间票只在「价目与套餐 → 门票」配（保存就是收银规则），餐价只认「餐饮 → 餐段」；全品类价目表不再管这三类——
-- 读条目时略过（价目表里原来的门票、夜间票、餐票条目留着不删、不改，改动记录照旧在），导入跳过并提示，页面上不能新增。
-- 这里只收拾以前按这三类对接、建出来的收银项目（分类编码 store.ticket / store.night / store.meal 是价目表对接时写到收银项目上的，
-- 只有这三类有，见 @shared/price-catalog 的 STORE_CATEGORY）：
--   · 价目表建的（catalog_managed）停用：餐票不再单卖（客人吃饭走餐厅入口登记，那一行是自定义行、不用这些项目），
--     门票、夜间票 8.1.34 起本来就不该能挂单；停用不删，已开的单照旧是开单时的名称与单价；
--   · 对接关系删掉（同页面上「取消对接」）：门店原有的收银项目不再归到这三类分类、恢复能在后台改价；价目表建的停用了，留着分类。
-- 风险已知：只改这三类分类的收银项目与它们的对接，不改价目表条目、不改表结构；回滚见 docs/rollback/866_price_moved_kinds.down.sql。

UPDATE service_items SET active = false, updated_at = clock_timestamp()
WHERE catalog_managed AND active AND catalog_category_code IN ('store.ticket', 'store.night', 'store.meal');

DELETE FROM price_catalog_links l USING service_items i
WHERE i.id = l.item_id AND i.catalog_category_code IN ('store.ticket', 'store.night', 'store.meal');

UPDATE service_items
SET catalog_key = NULL, catalog_category_code = NULL, catalog_category_name = NULL, catalog_group = NULL, catalog_sort = NULL, catalog_code = NULL,
    updated_at = clock_timestamp()
WHERE NOT catalog_managed AND catalog_category_code IN ('store.ticket', 'store.night', 'store.meal');
