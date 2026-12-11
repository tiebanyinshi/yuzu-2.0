// 普通画布（屏上的文字、图片、框……）按住 Ctrl / ⌘ / Shift 多选以后的「对齐」（店主 2026-12-11《品牌部电子菜单工作台需求汇总》第 1 条）：
// 先选中的那一块是参考，左对齐、左右居中、右对齐、上下居中都对到它，它自己不动；横向、竖向等距两头的不动（至少三块）。
// 自动排列里的（位置跟着排）、锁住的、功能块里不能挪的不挪；参考照样可以是它们。

import type { ReactNode } from 'react';
import { AlignCenterHorizontal, AlignCenterVertical, AlignEndVertical, AlignHorizontalDistributeCenter, AlignStartVertical, AlignVerticalDistributeCenter } from 'lucide-react';
import type { StudioDoc, StudioSurfaceDef } from '@shared/studio';
import { absBox, findNode, geometryRules, round1, updateNodes, type Box } from './model';
import { alignPlan, type AlignHow } from './snapping';

type Change = (fn: (d: StudioDoc) => StudioDoc, coalesce?: string) => void;

const ALIGN_BUTTONS: { how: AlignHow; label: string; icon: ReactNode; testId: string; tip: string }[] = [
  { how: 'left', label: '左对齐', icon: <AlignStartVertical className="size-4" />, testId: 'align-left', tip: '左边对齐到参考的左边' },
  { how: 'hcenter', label: '居中', icon: <AlignCenterVertical className="size-4" />, testId: 'align-hcenter', tip: '左右居中：中线对齐到参考的中线' },
  { how: 'right', label: '右对齐', icon: <AlignEndVertical className="size-4" />, testId: 'align-right', tip: '右边对齐到参考的右边' },
  { how: 'vcenter', label: '上下居中', icon: <AlignCenterHorizontal className="size-4" />, testId: 'align-vcenter', tip: '上下居中：对齐到参考的上下中线' },
  { how: 'hspace', label: '横向等距', icon: <AlignHorizontalDistributeCenter className="size-4" />, testId: 'align-hspace', tip: '两头的不动，中间的挪到间距一样（至少三个）' },
  { how: 'vspace', label: '竖向等距', icon: <AlignVerticalDistributeCenter className="size-4" />, testId: 'align-vspace', tip: '两头的不动，中间的挪到间距一样（至少三个）' },
];

/** 一排对齐的图标按钮（卡片模板的 alignPanel.tsx 与普通画布共用）；testPrefix 给测试编号换个前缀 */
export function AlignButtons({ disabledFor, onRun, testPrefix = 'studio-' }: { disabledFor: (how: AlignHow) => boolean; onRun: (how: AlignHow) => void; testPrefix?: string }) {
  return (
    <div className="grid grid-cols-3 gap-1.5">
      {ALIGN_BUTTONS.map((b) => (
        <button
          key={b.how}
          type="button"
          className="flex h-12 flex-col items-center justify-center gap-0.5 rounded border border-line text-ink-2 hover:border-pine hover:text-pine disabled:opacity-40 disabled:hover:border-line disabled:hover:text-ink-2"
          disabled={disabledFor(b.how)}
          title={b.tip}
          aria-label={b.label}
          onClick={() => onRun(b.how)}
          data-testid={`${testPrefix}${b.testId}`}
        >
          {b.icon}
          <span className="text-[12px] leading-none">{b.label}</span>
        </button>
      ))}
    </div>
  );
}

export function NodeAlign({ doc, screen, surface, selection, onChange }: { doc: StudioDoc; screen: string; surface: StudioSurfaceDef; selection: readonly string[]; onChange: Change }) {
  const boxes = new Map<string, Box>();
  const movable = new Set<string>();
  for (const id of selection) {
    const f = findNode(doc, screen, id);
    const b = absBox(doc, screen, id);
    if (!f || !b) continue;
    boxes.set(id, b);
    if (!f.node.locked && geometryRules(f.node, surface, f.flow).move) movable.add(id);
  }
  const ref = selection[0];
  const run = (how: AlignHow) =>
    onChange((d) => {
      const patches: Record<string, { x: number; y: number }> = {};
      for (const [id, mv] of alignPlan(boxes, how, undefined, ref && boxes.has(ref) ? ref : undefined)) {
        const f = movable.has(id) ? findNode(d, screen, id) : null;
        if (f) patches[id] = { x: round1(f.node.x + mv.dx), y: round1(f.node.y + mv.dy) };
      }
      return Object.keys(patches).length ? updateNodes(d, screen, patches) : d;
    });
  return (
    <div className="space-y-2" data-testid="studio-node-align">
      <h3 className="mb-2 text-[12.5px] font-bold text-ink-2">对齐</h3>
      <AlignButtons disabledFor={(how) => (how === 'hspace' || how === 'vspace' ? boxes.size < 3 : boxes.size < 2 || movable.size === 0)} onRun={run} testPrefix="studio-node-" />
      <p className="text-[12px] leading-snug text-ink-3">先选中的那一块是参考，对齐都对到它。自动排列里的、锁住的不挪。</p>
    </div>
  );
}
