-- 成本卡系统第二批（店主 2026-12-06，docs/COST_CARDS.md 第 8 节，CC1）：原料价格浮动流水。
--   material_price_changes：物料的折算单价（每库存单位，与 effectiveCost() 同一口径：移动平均成本，没入库过的按参考价起算）每变一次追加一条，
--     只追加；供应链改参考价、采购入库让平均成本变了、档案导入改了价，都由物料表上的触发器记下，不用各个写入点各记一份；
--     新建物料时有单价的记一条起点。改参考价的人与操作编号：接口里 SET LOCAL yuzu.staff_id、yuzu.op_key，没设的（入库、导入）为空。
--   成本卡按现价重算读的就是物料现在的单价，这张表只给价格曲线、变更日期用。
-- 风险已知：新建一张表、一个函数、物料表上两个 AFTER 触发器（只往新表插入，不改物料行；物料行已被调用方锁着，外键检查不另等锁）。
-- 回滚：docs/rollback/882_material_price_changes.down.sql。

CREATE FUNCTION yuzu_material_cost_e4(avg_cost_e4 bigint, cost_estimated boolean, ref_price_cents bigint, purchase_factor_milli bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE AS $$
  SELECT (CASE WHEN avg_cost_e4 > 0 OR NOT cost_estimated THEN avg_cost_e4
               WHEN ref_price_cents IS NOT NULL AND purchase_factor_milli > 0 THEN round(ref_price_cents::numeric * 10000000 / purchase_factor_milli)
               ELSE NULL END)::bigint
$$;
COMMENT ON FUNCTION yuzu_material_cost_e4(bigint, boolean, bigint, bigint) IS '物料的折算单价（每库存单位，1/10000 分），与 inventory/cost.ts 的 effectiveCost() 同一口径；还没有成本为空';

CREATE TABLE material_price_changes (
  id              bigserial PRIMARY KEY,
  material_id     bigint NOT NULL REFERENCES materials (id),
  kind            text NOT NULL CHECK (kind IN ('initial', 'ref_price', 'avg_cost')),
  old_cost_e4     bigint CHECK (old_cost_e4 >= 0),
  new_cost_e4     bigint CHECK (new_cost_e4 >= 0),
  old_ref_cents   bigint CHECK (old_ref_cents >= 0),
  new_ref_cents   bigint CHECK (new_ref_cents >= 0),
  changed_by      bigint REFERENCES staff (id),
  -- 改参考价那一次的操作编号（接口 SET LOCAL yuzu.op_key）：原样重提查到它就返回原来那次，不再写（Codex 审查 #278）；入库、导入的为空
  op_key          uuid UNIQUE,
  changed_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'initial' OR old_cost_e4 IS NULL)
);
CREATE INDEX material_price_changes_material_idx ON material_price_changes (material_id, changed_at DESC);
CREATE INDEX material_price_changes_at_idx ON material_price_changes (changed_at DESC);
CREATE INDEX material_price_changes_changed_by_idx ON material_price_changes (changed_by) WHERE changed_by IS NOT NULL;
COMMENT ON TABLE material_price_changes IS '成本卡系统第二批（2026-12-06）原料价格浮动流水：物料折算单价每变一次一条（initial 起点 / ref_price 改参考价 / avg_cost 入库改了平均成本）；只追加';
COMMENT ON COLUMN material_price_changes.old_cost_e4 IS '变之前的折算单价：每库存单位 1/10000 分；之前还没有成本为空';
COMMENT ON COLUMN material_price_changes.new_cost_e4 IS '变之后的折算单价：每库存单位 1/10000 分；变成没有成本为空';
COMMENT ON COLUMN material_price_changes.old_ref_cents IS '变之前的参考价（分，每采购单位）';
COMMENT ON COLUMN material_price_changes.new_ref_cents IS '变之后的参考价（分，每采购单位）';
CREATE TRIGGER material_price_changes_immutable BEFORE UPDATE OR DELETE ON material_price_changes FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();

CREATE FUNCTION yuzu_material_price_log() RETURNS trigger AS $$
DECLARE
  old_cost bigint;
  new_cost bigint := yuzu_material_cost_e4(NEW.avg_cost_e4, NEW.cost_estimated, NEW.ref_price_cents, NEW.purchase_factor_milli);
  who bigint := nullif(current_setting('yuzu.staff_id', true), '')::bigint;
  op uuid := nullif(current_setting('yuzu.op_key', true), '')::uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF new_cost IS NOT NULL THEN
      INSERT INTO material_price_changes (material_id, kind, new_cost_e4, new_ref_cents, changed_by)
      VALUES (NEW.id, 'initial', new_cost, NEW.ref_price_cents, who);
    END IF;
    RETURN NULL;
  END IF;
  old_cost := yuzu_material_cost_e4(OLD.avg_cost_e4, OLD.cost_estimated, OLD.ref_price_cents, OLD.purchase_factor_milli);
  IF old_cost IS DISTINCT FROM new_cost OR OLD.ref_price_cents IS DISTINCT FROM NEW.ref_price_cents THEN
    INSERT INTO material_price_changes (material_id, kind, old_cost_e4, new_cost_e4, old_ref_cents, new_ref_cents, changed_by, op_key)
    VALUES (NEW.id, CASE WHEN OLD.ref_price_cents IS DISTINCT FROM NEW.ref_price_cents THEN 'ref_price' ELSE 'avg_cost' END,
            old_cost, new_cost, OLD.ref_price_cents, NEW.ref_price_cents, who, op);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER materials_price_log_insert AFTER INSERT ON materials FOR EACH ROW EXECUTE FUNCTION yuzu_material_price_log();
CREATE TRIGGER materials_price_log_update AFTER UPDATE OF avg_cost_e4, cost_estimated, ref_price_cents, purchase_factor_milli ON materials
  FOR EACH ROW EXECUTE FUNCTION yuzu_material_price_log();

-- 已有物料：有单价的记一条起点（时间记成升级这一刻），曲线从这里开始
INSERT INTO material_price_changes (material_id, kind, new_cost_e4, new_ref_cents)
SELECT id, 'initial', yuzu_material_cost_e4(avg_cost_e4, cost_estimated, ref_price_cents, purchase_factor_milli), ref_price_cents
FROM materials
WHERE yuzu_material_cost_e4(avg_cost_e4, cost_estimated, ref_price_cents, purchase_factor_milli) IS NOT NULL
ORDER BY id;
