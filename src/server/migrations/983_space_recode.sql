-- 店主 2026-12-10（docs/CRM_ROOM_FLOW.md 第 22 节）：后台「空间台账 → 房态房型」按板块 → 大类 → 房型 → 房间逐级查看、修改，房间号也能改。
-- 032 的 yuzu_space_guard() 一律不许改空间编码；这里换成：只有「改房号」接口在事务里 SET LOCAL yuzu.space_recode = 'on' 时放行，
-- 其余路径（编辑空间、导入、批量建房间、房型台账导入）照旧拒绝，不会顺手把编码改掉。
-- 改了的编码也不能撞上别的空间的床位号（773 的触发器只在改床位号与新建时查，这里补上改编码这一种）；编码之间重复照旧由 spaces_code_uq 拦。
-- 历史单据、钟单、审计都按空间编号关联，不回写；旧编码由接口记成这间的「旧名」别名，搜得到。
-- 风险已知：只换一个触发器函数（删除、区域要在同一层两条照旧），不加表、不加列、不改数据、不加操作编号类型；回滚见 docs/rollback/983_space_recode.down.sql（换回 032 的函数）。
CREATE OR REPLACE FUNCTION yuzu_space_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  zone_floor bigint;
  clash text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '空间不能删除，不用了请停用' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.code IS DISTINCT FROM OLD.code THEN
    IF current_setting('yuzu.space_recode', true) IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION '空间编码建好后不能改' USING ERRCODE = 'P0001';
    END IF;
    SELECT code INTO clash FROM spaces WHERE store_id = NEW.store_id AND id <> NEW.id AND bed_no = NEW.code LIMIT 1;
    IF clash IS NOT NULL THEN
      RAISE EXCEPTION '编码 % 已是床位 % 的床位号', NEW.code, clash USING ERRCODE = '23505';
    END IF;
  END IF;
  IF NEW.zone_id IS NOT NULL THEN
    SELECT floor_id INTO zone_floor FROM zones WHERE id = NEW.zone_id;
    IF zone_floor IS DISTINCT FROM NEW.floor_id THEN
      RAISE EXCEPTION '空间的区域要在同一层' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;

COMMENT ON FUNCTION yuzu_space_guard() IS '空间：不能删除；编码只在「改房号」接口（yuzu.space_recode = on）里改、不撞床位号；区域要在同一层（032，983 改）';
