import type { Db } from '../../db';

// 配方行和待扣事件都只记数量，没有保存独立的库存单位。即使物料还没有流水，改单位也会把原用量解释成另一种数量。
// 批量导入与回退共用一份集合，不按物料逐条查询。待扣包含已经领走但还没有开好出库单的批次。
export function usageMaterials(db: Db) {
  return db`
    SELECT l.material_id FROM item_recipe_lines l JOIN item_recipes r ON r.id = l.recipe_id WHERE r.status = 'active'
    UNION
    SELECT e.material_id FROM stock_usage_events e WHERE e.state = 'pending'`;
}
