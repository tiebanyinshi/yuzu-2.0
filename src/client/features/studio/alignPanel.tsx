// 右边属性栏的「对齐」（8.4.x 需求六的几块对齐、等距；店主 2026-12-11《品牌部电子菜单工作台需求汇总》第 1 条改成图标、按参考对齐）：
// 按住 Ctrl（Mac 是 ⌘，Shift 也行）点画布上别的元素或块加选，先选中的那一个是参考——左对齐、左右居中、右对齐、上下居中都对到它，它自己不动；
// 横向、竖向等距照原来（两头的不动，至少三个）。只选了一个时这里只写怎么加选。

import type { StudioDoc } from '@shared/studio';
import { cn } from '../../lib/utils';
import { AlignButtons } from './nodeAlign';
import { PanelTitle } from './panels';
import { alignPicks, pickBlocked, pickLabel, picksOf } from './pickAlign';
import type { AlignHow } from './snapping';
import { splitPick, type TplEditor } from './tplEditor';

type Change = (fn: (d: StudioDoc) => StudioDoc, coalesce?: string) => void;

const MOD = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

/** 选中了几个（加选过）：按参考对齐、等距 */
export function AlignPanel({ tpl, doc, big, onChange }: { tpl: TplEditor; doc: StudioDoc; big: boolean; onChange: Change }) {
  const mode = big ? 'big' : 'design';
  const picks = picksOf(tpl);
  const measured = picks.filter((id) => (splitPick(id).part ? tpl.allParts?.has(id) : tpl.boxes?.has(id)));
  const hasParts = picks.some((id) => splitPick(id).part);
  const run = (how: AlignHow) => onChange((d) => alignPicks(d, tpl, picks, tpl.boxes, tpl.allParts, how, mode, tpl.sync));
  return (
    <div className="space-y-2.5" data-testid="studio-align">
      <PanelTitle
        aside={
          <button type="button" className="text-[12px] text-pine underline" onClick={() => tpl.select(null)}>
            取消选中
          </button>
        }
      >
        对齐 · 选中了 {picks.length} 个
      </PanelTitle>
      <ol className="space-y-1 text-[12px] leading-snug text-ink-2" data-testid="studio-align-picks">
        {picks.map((id, i) => {
          const blocked = pickBlocked(doc, tpl, id);
          return (
            <li key={id} className="flex items-baseline gap-1.5">
              <span className={cn('inline-flex min-w-5 shrink-0 justify-center rounded px-1 text-[12px] font-bold text-white tabular-nums', i === 0 ? 'bg-ember' : 'bg-[rgb(139_92_246)]')}>
                {i + 1}
              </span>
              <span className="min-w-0">
                {pickLabel(tpl.layout, id)}
                {i === 0 && <b className="ml-1 text-ember-deep">参考</b>}
                {blocked && i > 0 && <span className="ml-1 text-ink-3">（{blocked}，不挪）</span>}
              </span>
            </li>
          );
        })}
      </ol>
      <AlignButtons disabledFor={(how) => (how === 'hspace' || how === 'vspace' ? measured.length < 3 : measured.length < 2)} onRun={run} />
      <p className="text-[12px] leading-snug text-ink-3">
        按住 {MOD}（或 Shift）点画布上的元素、块加选或去掉；1 号是参考（先选中的），对齐都对到它，它自己不动。
        {hasParts ? (tpl.sync ? '两档联动开着：元素在另一档挪同样的距离（另一档切过去看一眼）。' : '只改这一档。') : tpl.sync ? '两档联动开着：另一档也按它自己的位置对齐、等距。' : '只改这一档。'}
        方向键一起挪。
      </p>
    </div>
  );
}

/** 只选了一个：对齐怎么用（加选以后这里换成对齐的按钮） */
export function AlignHint() {
  return (
    <div className="rounded-md border border-dashed border-line px-2.5 py-2 text-[12px] leading-snug text-ink-3" data-testid="studio-align-hint">
      <b className="text-ink-2">对齐</b>：按住 {MOD} 点画布上别的元素（别的菜的菜名、价格……）或块加选，这一个就是参考；加选以后这里出「左对齐、居中、右对齐」。
    </div>
  );
}
