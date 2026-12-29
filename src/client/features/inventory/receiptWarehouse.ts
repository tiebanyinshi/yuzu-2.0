import { CENTRAL_WAREHOUSE_ID, type Material } from '@shared/inventory';
import { SHELF_MAX } from '@shared/inbound';
import type { FormState } from './docDraft';

type Location = Pick<Material, 'location'>;

export function defaultShelfIn(m: Location | undefined, wh: number) {
  return wh === CENTRAL_WAREHOUSE_ID && m ? m.location.trim().slice(0, SHELF_MAX) : '';
}

/** 整单、逐行共用。切换到逐行模式本身不改变任何入库位置。 */
export function changeWarehouse(form: FormState, target: number | 'lines', materials: ReadonlyMap<number, Location>, lineKey?: string): FormState {
  const perLineWarehouse = target === 'lines' || lineKey !== undefined;
  const lines = form.lines.map((line) => {
    const from = (form.perLineWarehouse ? line.warehouseId : form.warehouseId) ?? CENTRAL_WAREHOUSE_ID;
    const to = target === 'lines' || (lineKey !== undefined && line.key !== lineKey) ? from : target;
    const m = materials.get(line.materialId);
    const follows = !line.shelfTouched && (line.shelf ?? '') === defaultShelfIn(m, from);
    return { ...line, warehouseId: perLineWarehouse ? to : null, ...(from !== to && follows ? { shelf: defaultShelfIn(m, to) } : {}) };
  });
  return { ...form, perLineWarehouse, warehouseId: perLineWarehouse || target === CENTRAL_WAREHOUSE_ID ? null : target, lines };
}
