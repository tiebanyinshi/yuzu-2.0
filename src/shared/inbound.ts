// 库存入库优化（店主 2026-12-07《库存入库功能优化需求说明》，docs/INBOUND.md）：
// 收货行的货架位置、按货架看库存的类型，入库时从物料档案查物品（名称 / 编号模糊、条码精确）与扫码枪识别的纯函数。

import type { Material } from './inventory';
import { poLineDue } from './purchasing';

/** 收货行的货架位置（迁移 950 inv_doc_lines.shelf）：说明这一行入库的东西放在哪的一段文字（店主 2026-12-08：不建货架档案，IB3） */
export const SHELF_MAX = 40;

/** 按货架看库存的一行（只读推算，docs/INBOUND.md 第 5 节，IB6）：shelf 为空字符串 = 未填货架 */
export interface ShelfStockRow {
  materialId: number;
  shelf: string;
  qtyMilli: number;
}

// ───────────────────────── 查物品（P01） ─────────────────────────

export interface MaterialSearch {
  /** 条码或编号与输入完全一样的（不分大小写）：扫码时只有一条就直接带入 */
  exact: Material[];
  /** 名称 / 编号 / 规格 / 条码 / 分类 / 库位里含输入的每一段（空格分开）：下拉列表，精确命中的排在前面 */
  list: Material[];
  /** 模糊首项有同名备选时，即使另一规格在显示上限外也要提醒。 */
  firstHasNamesake?: boolean;
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * 从物料档案里查（IB10、IB12）：只查在用的库存物料；精确命中条码或编号的放在最前面。
 * 查不到（list 为空）时页面提示「物品未建档，请先到物品档案建档」，不另建临时物品。
 */
export function searchMaterials(materials: readonly Material[], q: string, limit = 40): MaterialSearch {
  const query = norm(q);
  const usable = materials.filter((m) => m.tracked && m.active);
  if (!query) return { exact: [], list: usable.slice(0, limit) };
  const exact = usable.filter((m) => (m.barcode !== null && norm(m.barcode) === query) || norm(m.code) === query || !!m.formerCodes?.some((c) => norm(c) === query));
  const parts = query.split(/\s+/).filter(Boolean);
  const fuzzy = usable.filter((m) => {
    if (exact.includes(m)) return false;
    const text = `${m.code} ${m.barcode ?? ''} ${m.name} ${m.specification} ${m.brand ?? ''} ${m.category} ${m.location} ${m.formerCodes?.join(' ') ?? ''}`.toLowerCase();
    return parts.every((p) => text.includes(p));
  });
  const first = fuzzy[0];
  const firstHasNamesake = !exact.length && !!first && fuzzy.some((m) => m.id !== first.id && m.name.trim() === first.name.trim());
  return { exact, list: [...exact, ...fuzzy].slice(0, limit), firstHasNamesake };
}

// ───────────────────────── 扫码枪（P01、P03） ─────────────────────────

/**
 * 扫码枪按键盘输入：一串字符连着打进来（两键间隔很短）再按回车。人手打字的间隔一般在 80 毫秒以上，
 * 扫码枪在 10–30 毫秒（IB11：间隔不超过 SCAN_GAP_MS、至少 SCAN_MIN_LENGTH 个字符、以回车结束算扫码）。
 */
export const SCAN_GAP_MS = 35;
export const SCAN_MIN_LENGTH = 4;

export interface ScanBurst {
  /** 这一串从哪一键开始（页面据此把扫进别的输入框的字符撤回） */
  startedAt: number;
  chars: string;
  last: number;
}

/**
 * 喂一个按键：可打印的单个字符接到当前这一串（间隔超过 SCAN_GAP_MS 就重新开始一串）；回车时这一串够长、够快就是扫码，返回扫到的码。
 * 纯函数：给定上一个状态与按键，返回新状态与（回车时）扫到的码。
 */
export function feedScanKey(burst: ScanBurst | null, key: string, at: number): { burst: ScanBurst | null; code: string | null } {
  if (key === 'Enter') {
    const ok = !!burst && burst.chars.length >= SCAN_MIN_LENGTH && at - burst.last <= SCAN_GAP_MS * 3;
    return { burst: null, code: ok ? burst!.chars : null };
  }
  if (key.length !== 1) return { burst: null, code: null };
  if (!burst || at - burst.last > SCAN_GAP_MS) return { burst: { startedAt: at, chars: key, last: at }, code: null };
  return { burst: { ...burst, chars: burst.chars + key, last: at }, code: null };
}

// ───────────────────────── 采购在途（2026-12-09《ERP 供应链模块优化》需求 7） ─────────────────────────

/** 看多近的采购单（按下单日期）：0 = 全部在途 */
export const IN_TRANSIT_DAYS = [7, 30, 90, 0] as const;
export type InTransitDays = (typeof IN_TRANSIT_DAYS)[number];

/**
 * 采购在途的一行（docs/ERP_SUPPLY_1209.md 第 10 节）：已确认、没关闭的采购单上还没到齐的一行。数量都是库存单位，不带价格。
 * 关联部门取采购单这一行关联的需求单的申请部门（一行可以合并几个部门的需求）；没关联需求单的（补货、库管直接下的）为空。
 */
export interface InTransitLine {
  poLineId: number;
  poId: number;
  poNo: string;
  supplierName: string;
  orderDate: string;
  /** 采购单上的预计到货日期（没填为空） */
  expectedDate: string | null;
  /** 预计到货日期已经过了还没到齐 */
  late: boolean;
  materialId: number;
  materialCode: string;
  materialName: string;
  specification: string;
  inventoryUnit: string;
  /** 物料档案的库位（收货时默认放这里） */
  location: string;
  orderedMilli: number;
  receivedMilli: number;
  remainingMilli: number;
  departments: { id: number; name: string; requestNos: string[] }[];
}

export interface InTransitList {
  days: InTransitDays;
  /** 下单日期从哪天起（全部在途时为空） */
  since: string | null;
  lines: InTransitLine[];
}

// ── 几张采购单一起收货（店主 2026-12-12，docs/INBOUND.md 第 7 节） ──

/** 一次收货最多关联几张采购单（同一供应商） */
export const RECEIPT_BATCH_MAX_POS = 10;

/** 核对用的采购单：只要每行订了多少、已收多少 */
export interface ReceiptCheckPo {
  id: number;
  docNo: string;
  lines: { id: number; materialId: number; materialName: string; baseQtyMilli: number; stoppedMilli?: number; receivedMilli: number; inventoryUnit: string }[];
}

/**
 * 页面上的一行：第几行（从 1 数）、对应哪一行采购单行（另加的为空）、送达数量（没填好为空）。
 * 比的是送达不是合格实收：送齐了、其中拒收或待判的，那一行自己已经写了数量与原因（拒收原因必填），不再算对不上。
 */
export interface ReceiptCheckLine {
  row: number;
  materialId: number;
  poLineId: number | null;
  deliveredMilli: number | null;
}

/**
 * 收货明细与关联的采购单对不上的地方（IB16）：
 *   · missing：采购单里还没到齐的一行没在明细里（删掉了，或还没带出）；
 *   · short：送达的比采购单还差的少（部分到货）；
 *   · over：送达的比采购单还差的多（称重多到，或多送的拒收了）；
 *   · extra：采购单以外另加的物品。
 * 先列另加的、再列没收的、最后列数量不同的；没关联采购单的不核对。
 */
export type ReceiptDiff =
  | { kind: 'extra'; row: number; materialId: number }
  | { kind: 'missing'; poId: number; poNo: string; poLineId: number; materialId: number; name: string; outstandingMilli: number; unit: string }
  | { kind: 'short' | 'over'; row: number; poNo: string; name: string; deliveredMilli: number; outstandingMilli: number; unit: string };

export function receiptDiffs(pos: readonly ReceiptCheckPo[], lines: readonly ReceiptCheckLine[]): ReceiptDiff[] {
  if (pos.length === 0) return [];
  const used = new Set(lines.map((l) => l.poLineId).filter((x): x is number => x !== null));
  const byLine = new Map(pos.flatMap((po) => po.lines.map((pl) => [pl.id, { po, pl }] as const)));
  const extra: ReceiptDiff[] = [];
  const qty: ReceiptDiff[] = [];
  for (const l of lines) {
    if (l.poLineId === null) {
      extra.push({ kind: 'extra', row: l.row, materialId: l.materialId });
      continue;
    }
    const hit = byLine.get(l.poLineId);
    if (!hit || l.deliveredMilli === null) continue;
    const outstanding = Math.max(0, poLineDue(hit.pl) - hit.pl.receivedMilli);
    if (l.deliveredMilli === outstanding) continue;
    qty.push({
      kind: l.deliveredMilli < outstanding ? 'short' : 'over',
      row: l.row,
      poNo: hit.po.docNo,
      name: hit.pl.materialName,
      deliveredMilli: l.deliveredMilli,
      outstandingMilli: outstanding,
      unit: hit.pl.inventoryUnit,
    });
  }
  const missing: ReceiptDiff[] = pos.flatMap((po) =>
    po.lines
      .filter((pl) => poLineDue(pl) > pl.receivedMilli && !used.has(pl.id))
      .map((pl) => ({
        kind: 'missing' as const,
        poId: po.id,
        poNo: po.docNo,
        poLineId: pl.id,
        materialId: pl.materialId,
        name: pl.materialName,
        outstandingMilli: poLineDue(pl) - pl.receivedMilli,
        unit: pl.inventoryUnit,
      })),
  );
  return [...extra, ...missing, ...qty];
}

/** 对不上的地方的「样子」：哪几处、哪一种（不含数量）。变了要重新勾「已核对」，只改数量不用 */
export const receiptDiffKey = (diffs: readonly ReceiptDiff[]) =>
  diffs.map((d) => (d.kind === 'missing' ? `m${d.poLineId}` : d.kind === 'extra' ? `e${d.row}:${d.materialId}` : `${d.kind[0]}${d.row}`)).join('|');
