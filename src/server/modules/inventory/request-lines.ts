import type { Tx } from '../../db';
import { conflict, unprocessable } from '../../lib/errors';
import { requestLineIssuedSql, requestLineStopLiveSql, sourcingHolds } from './common';
import { requestLineHeldSql } from './holds';

/**
 * 需求行能不能拿去转采购单、发起询价：要已通过、没在终止、没整行从库存领用、总仓也没留好货，没被别的有效采购单（撤回的不算）或没撤销的询价单占着；
 * 需求行选了物料的，物料要一致。先按 id 升序锁住需求单再核对，同一行需求不会被两张单同时拿走。
 * kept：本来就在这张单上的需求行（只核对物料）；poId、sourcingEventId 是这张采购单自己、它来自的询价单，不算被占。
 */
export async function assertRequestLinesFree(
  tx: Tx,
  lines: { materialId: number; requestLineIds?: number[] }[],
  o: { purpose: '转采购单' | '发起询价'; inSourcing: (name: string, docNo: string) => string; kept?: ReadonlySet<number>; poId?: number | null; sourcingEventId?: number | null },
) {
  const all = lines.flatMap((l) => l.requestLineIds ?? []);
  const added = all.filter((r) => !o.kept?.has(r));
  if (added.length > 0) {
    await tx`
      SELECT r.id FROM purchase_requests r
      WHERE r.id IN (SELECT request_id FROM purchase_request_lines WHERE id IN ${tx(added)})
      ORDER BY r.id FOR UPDATE`;
  }
  const rows = await tx<
    { id: number; name: string; materialId: number | null; status: string; docNo: string; takenBy: string | null; inSourcing: string | null; issued: boolean; held: boolean; stopping: boolean }[]
  >`
    SELECT l.id, l.name, l.material_id, r.status, r.doc_no, ${requestLineStopLiveSql(tx)} AS stopping,
           -- 整行从库存领用、补发齐了的（8.1.10 核库转领用；8.2.6 起补发也算）不再买
           ${requestLineIssuedSql(tx)} >= l.qty_milli AS issued,
           -- 已经发的加上总仓留着的够了，等库管发
           ${requestLineHeldSql(tx)} > 0 AND ${requestLineIssuedSql(tx)} + ${requestLineHeldSql(tx)} >= l.qty_milli AS held,
           (SELECT po.doc_no FROM purchase_order_line_requests x JOIN purchase_order_lines pl ON pl.id = x.po_line_id
              JOIN purchase_orders po ON po.id = pl.po_id
             WHERE x.request_line_id = l.id AND po.status <> 'cancelled' ${o.poId ? tx`AND po.id <> ${o.poId}` : tx``} LIMIT 1) AS taken_by,
           (SELECT e.doc_no FROM sourcing_line_requests sr JOIN sourcing_lines sl ON sl.id = sr.sourcing_line_id
              JOIN sourcing_events e ON e.id = sl.event_id
             WHERE sr.request_line_id = l.id AND ${sourcingHolds(tx)} ${o.sourcingEventId ? tx`AND e.id <> ${o.sourcingEventId}` : tx``} LIMIT 1) AS in_sourcing
    FROM purchase_request_lines l JOIN purchase_requests r ON r.id = l.request_id
    WHERE l.id IN ${tx(all)}`;
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  for (const l of lines) {
    for (const rid of l.requestLineIds ?? []) {
      const r = byId.get(rid);
      if (!r) throw unprocessable('REQUEST_LINE_NOT_FOUND', '需求单的行不存在，请刷新后重试');
      if (r.materialId !== null && Number(r.materialId) !== l.materialId) throw unprocessable('REQUEST_MATERIAL_MISMATCH', `「${r.name}」的物料与需求单不一致`);
      if (o.kept?.has(rid)) continue;
      if (r.status !== 'approved') throw conflict('REQUEST_NOT_APPROVED', `需求单 ${r.docNo} 还没通过审核，不能${o.purpose}`);
      if (r.stopping) throw conflict('REQUEST_LINE_STOPPED', `「${r.name}」部门已经终止、或在等终止确认（需求单 ${r.docNo}），不能${o.purpose}`);
      if (r.issued) throw conflict('REQUEST_LINE_ISSUED', `「${r.name}」已经从库存领用，不用再买`);
      if (r.held) throw conflict('REQUEST_LINE_HELD', `「${r.name}」总仓已经留好货，等库管发，不用再买`);
      if (r.takenBy) throw conflict('REQUEST_LINE_ORDERED', `「${r.name}」已经在采购单 ${r.takenBy} 里`, { docNo: r.takenBy });
      if (r.inSourcing) throw conflict('REQUEST_LINE_IN_SOURCING', o.inSourcing(r.name, r.inSourcing), { docNo: r.inSourcing });
    }
  }
}
