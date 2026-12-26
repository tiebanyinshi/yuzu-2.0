// 小仓里的位置（店主 2026-12-25，docs/DEPT_ASSETS.md 第 2.2、4 节）：更衣区、部门库房这样的地方，和每样东西放在哪几处。
// 位置只作标注：账仍是一个小仓一个数，换位置不开单、不动账；「应放数量」只作参考，不随领用增减。前后端共用。

export const PLACE_NAME_MAX = 20;
export const PLACE_NOTE_MAX = 100;
/** 一个小仓最多设几个位置、一样东西最多放几处、一次最多标几样 */
export const PLACES_MAX = 60;
export const PLACES_PER_MATERIAL_MAX = 10;
export const PLACE_BATCH_MAX = 500;

export interface WarehousePlace {
  id: number;
  name: string;
  /** 从小到大就是盘点路线 */
  sortNo: number;
  note: string;
  /** 位置的照片；没有为空。换了照片地址会变 */
  photoUrl: string | null;
  active: boolean;
  version: number;
}

/** 某样东西放在某一处：一样东西放几处就有几条 */
export interface MaterialPlace {
  materialId: number;
  placeId: number;
  /** 应放数量（库存单位的千分之一），只作参考；没填为空 */
  parMilli: number | null;
  /** 来货先放这里：一样东西最多一处 */
  receiveHere: boolean;
}

export interface DeptPlaces {
  departmentId: number;
  warehouseId: number;
  /** 按盘点路线排；默认只有在用的，管位置的人另能看到停用的 */
  places: WarehousePlace[];
  /** 只有在用位置上的 */
  materials: MaterialPlace[];
  can: {
    /** 加、改名、排序、停用位置：部门主管、店主 */
    manage: boolean;
    /** 给东西标位置：本部门的人、店主、管所有小仓的 */
    tag: boolean;
  };
}

/** add 这里也放；move 只放这里（别处的去掉）；remove 不在这里 */
export const PLACE_PUT_MODES = ['add', 'move', 'remove'] as const;
export type PlacePutMode = (typeof PLACE_PUT_MODES)[number];

/**
 * 到了这么多，每一处该放多少（签收领料时写给员工看，只是建议）。
 * 一处的全放那里；标了「来货先放这里」的先全放那里；几处都填了应放数量的按比例分，尾差给第一处；其余的分不出，返回空。
 */
export function splitToPlaces(qtyMilli: number, places: readonly MaterialPlace[], stepMilli = 1000): { placeId: number; qtyMilli: number }[] | null {
  if (places.length === 0) return null;
  const first = places.length === 1 ? places[0]! : places.find((p) => p.receiveHere);
  if (first) return [{ placeId: first.placeId, qtyMilli }];
  if (places.some((p) => p.parMilli === null)) return null;
  const total = places.reduce((n, p) => n + p.parMilli!, 0);
  const rest = places.slice(1).map((p) => ({ placeId: p.placeId, qtyMilli: Math.floor((qtyMilli * p.parMilli!) / total / stepMilli) * stepMilli }));
  const head = { placeId: places[0]!.placeId, qtyMilli: qtyMilli - rest.reduce((n, r) => n + r.qtyMilli, 0) };
  return [head, ...rest].filter((r) => r.qtyMilli > 0);
}
