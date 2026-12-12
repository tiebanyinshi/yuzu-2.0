-- 柚子饭堂后台「导入一周菜单」（店主 2026-12-12，docs/CANTEEN.md 第 7.1 节）：后台「柚子饭堂 → 菜单」原来只能看，
-- 现在能直接导入厨房每周发的员工餐菜单表（.xls / .xlsx / CSV），先预览再导入。导入的经办人是系统账号（staff），
-- 不是饭卡（canteen_employees）：菜单加一列 updated_by_staff，updated_by（饭卡）改成可空，两者恰好有一个。
-- 只加列、去掉一条 NOT NULL（不改数据）；外键与 CHECK 先 NOT VALID，677 再 VALIDATE；外键建索引。不加操作编号类型
-- （导入照商品库导入的做法：带预览算出的摘要，预览以后菜单被改过就拒绝；原样重提时已经都是表里的样子，回「没有要改的」）。
-- 风险已知：updated_by 去掉 NOT NULL，现有的菜单都有值，CHECK 对它们成立；手机上保存菜单时把 updated_by_staff 清空（menus.ts）。
-- 回滚：docs/rollback/676_canteen_menu_import.down.sql（已有后台导入的菜单时中止）。

ALTER TABLE canteen_menus ADD COLUMN updated_by_staff bigint;
ALTER TABLE canteen_menus ADD CONSTRAINT canteen_menus_updated_by_staff_fkey FOREIGN KEY (updated_by_staff) REFERENCES staff (id) NOT VALID;
ALTER TABLE canteen_menus ALTER COLUMN updated_by DROP NOT NULL;
ALTER TABLE canteen_menus ADD CONSTRAINT canteen_menus_updated_by_one_check CHECK ((updated_by IS NULL) <> (updated_by_staff IS NULL)) NOT VALID;
CREATE INDEX canteen_menus_updated_by_staff_fk_idx ON canteen_menus (updated_by_staff) WHERE updated_by_staff IS NOT NULL;
COMMENT ON COLUMN canteen_menus.updated_by IS '最后保存的人（饭卡，canteen_employees.id）：员工小程序「厨房」里改菜单的同事；后台导入的为空（见 updated_by_staff），两者恰好有一个';
COMMENT ON COLUMN canteen_menus.updated_by_staff IS '最后一次由后台「导入一周菜单」写的经办人（staff.id，店主 2026-12-12）；手机上再保存时清空、记回 updated_by';
