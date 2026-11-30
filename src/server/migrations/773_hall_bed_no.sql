-- 8.2.37 房态中心改造第三项（店主 2026-11-30《房态中心改造》，docs/V8237_ROOM_CENTER.md 第 3 节）：休息大厅的床位自定义编号。
-- 空间编码建好后不能改（032 的触发器），历史单据、钟单、审计都按空间编号关联、按编码显示；所以床位号另记一列 bed_no：
-- 不填就用空间编码（原来的自动编号），填了房态中心、钟房、开单选床位都显示它；历史单据照旧，不回写。
-- 全店唯一：床位号之间不重复，也不能与任何空间的编码重复（反过来新建空间的编码也不能撞上已有的床位号）。
-- 页面与接口在台账锁（lockLedger）里先查、报清楚是哪张床位；这里的唯一索引与触发器兜底。
-- 风险已知：只加一列可空的列、一个部分唯一索引、一个触发器函数；不改已有数据；回滚见 docs/rollback/773_hall_bed_no.down.sql。

ALTER TABLE spaces ADD COLUMN bed_no text CHECK (bed_no ~ '^[0-9A-Z]{2,10}$');
COMMENT ON COLUMN spaces.bed_no IS '床位号（迁移 773，休息大厅自定义编号）：2～10 位大写字母或数字，全店唯一、不与空间编码重复；空为用空间编码';
CREATE UNIQUE INDEX spaces_bed_no_uq ON spaces (store_id, bed_no) WHERE bed_no IS NOT NULL;

CREATE FUNCTION yuzu_space_bed_no_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  clash text;
BEGIN
  IF NEW.bed_no IS NOT NULL THEN
    SELECT code INTO clash FROM spaces WHERE store_id = NEW.store_id AND id <> NEW.id AND code = NEW.bed_no LIMIT 1;
    IF clash IS NOT NULL THEN
      RAISE EXCEPTION '编号 % 已是空间编码', NEW.bed_no USING ERRCODE = '23505';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT code INTO clash FROM spaces WHERE store_id = NEW.store_id AND id <> NEW.id AND bed_no = NEW.code LIMIT 1;
    IF clash IS NOT NULL THEN
      RAISE EXCEPTION '编码 % 已是床位 % 的床位号', NEW.code, clash USING ERRCODE = '23505';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER spaces_bed_no_guard BEFORE INSERT OR UPDATE OF bed_no ON spaces
  FOR EACH ROW EXECUTE FUNCTION yuzu_space_bed_no_guard();
