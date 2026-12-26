// 旧货入库、旧货出库页里的两块：每一项取表格的哪一列；录好以后的结果。
import { Link } from 'react-router';
import { CircleCheck, PackageOpen } from 'lucide-react';
import { OLD_STOCK_COL_LABELS, OLD_STOCK_COLS, OLD_STOCK_MUST, type OldStockCol, type OldStockResult, type OldStockWay } from '@shared/old-stock';
import { formatQty } from '@shared/quantity';
import { Select } from '../../../components/ui';
import type { ColumnMap } from './rows';

/** 必填的三项认不出时一定要选 */
export function Columns({ way, map, header, onChange }: { way: OldStockWay; map: ColumnMap; header: string[]; onChange: (m: ColumnMap) => void }) {
  const must = (c: OldStockCol) => OLD_STOCK_MUST.includes(c);
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {OLD_STOCK_COLS[way].map((c) => (
          <label key={c} className="flex min-w-0 flex-col gap-1.5">
            <span className="text-[12.5px] font-semibold text-ink-2">
              {OLD_STOCK_COL_LABELS[c]}
              <span className="font-normal text-ink-3"> 取哪一列{must(c) ? '' : '（选填）'}</span>
            </span>
            <Select value={map[c] ?? ''} onChange={(e) => onChange({ ...map, [c]: e.target.value === '' ? null : Number(e.target.value) })} className="text-[13px]" data-testid={`old-col-${c}`}>
              <option value="">{must(c) ? '请选' : '没有这一列'}</option>
              {header.map((h, i) => (
                <option key={i} value={i}>
                  {h || `第 ${i + 1} 列`}
                </option>
              ))}
            </Select>
          </label>
        ))}
      </div>
      <p className="text-[12.5px] text-ink-3">改了列会按表格重新读一遍，在下面改过的要重改。</p>
    </div>
  );
}

/** 单号最多写出这么多个，再多只说几张 */
const DOCS_SHOWN = 12;
export function Made({ way, result: r, left }: { way: OldStockWay; result: OldStockResult; left: number }) {
  return (
    <section className="space-y-3 rounded-lg border border-pine/40 bg-card p-5 shadow-card" data-testid="old-done">
      <div className="flex flex-wrap items-center gap-3">
        <CircleCheck className="size-6 shrink-0 text-pine" />
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-[15px] font-bold">
            已{way === 'in' ? '入库' : '出库'} {r.import.rowCount} 行{left > 0 && `，还有 ${left} 行留在下面`}
          </p>
          <p className="text-[12.5px] text-ink-3">
            {way === 'in' ? '系统库存已经更新。' : '已经从总仓减掉、记到部门小仓。'}
            {r.made.length > 0 && `新建了 ${r.made.length} 样，编码在下面，没填的资料由采购补。`}
            录错了，到「库存 → 单据」里冲销对应的单子。
          </p>
        </div>
        <Link to="/inventory" className="tap relative flex h-10 items-center gap-2 rounded-md bg-pine px-3.5 text-[13.5px] font-bold text-paper hover:bg-pine-hover">
          <PackageOpen className="size-4" />
          去库存看看
        </Link>
      </div>
      <ul className="flex flex-wrap gap-2 text-[12.5px]" aria-label="生成的单子">
        {r.docs.slice(0, DOCS_SHOWN).map((d) => (
          <li key={d.id} className="num rounded-md border border-line px-2.5 py-1 text-ink-2">
            {d.docNo} · {d.docDate}
            {d.department && ` · ${d.department}`} · {d.lines} 行
          </li>
        ))}
        {r.docs.length > DOCS_SHOWN && <li className="px-1 py-1 text-ink-3">等 {r.docs.length} 张单</li>}
      </ul>
      {r.made.length > 0 && (
        <ul className="scroll-thin flex max-h-60 flex-wrap gap-2 overflow-y-auto overscroll-contain" aria-label="新建的物品">
          {r.made.map((t) => (
            <li key={t.id} className="flex max-w-full items-baseline gap-2 rounded-md bg-paper-2 px-3 py-1.5 text-[13px]">
              <span className="num shrink-0 text-[12px] font-semibold text-ink-3">{t.code}</span>
              <b className="min-w-0 [overflow-wrap:anywhere]">{t.name}</b>
              <span className="num shrink-0 whitespace-nowrap">
                {formatQty(t.qtyMilli)} {t.unit}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
