// 工作台的复制粘贴（Ctrl / ⌘ + C、V；店主 2026-12-15《工作台优化需求》第 1 条，docs/EMENU_STUDIO_1215.md 第 2 节）：
//   · 普通画布：选中的节点（功能块一屏只有一个，不复制）；同一屏一次次往右下错开 16，换一屏放在原来的位置（pasteNodes）；
//   · 「版式」：选中的块与元素，贴到选中的，没选中贴到同一编号（@shared/studio/emenu-clip.ts，editActions.tsx）；
//     选中的是新增的图片、文字（2026-12-19，tplNodes.tsx）时与普通画布一样贴出新的一份，钉在正在改的这一页 / 这一种版式。
// 剪贴板只在这个页面里（不进系统剪贴板）。从 StudioPage 里拆出来（那个文件已经很长）。

import { useMemo, useRef, type RefObject } from 'react';
import { STUDIO_LIMITS, type NodePin, type StudioDoc, type StudioNode, type TplClip } from '@shared/studio';
import { useToast } from '../../components/Toast';
import { copyTemplatePicks, pasteTemplatePicks } from './editActions';
import { findNode, pasteNodes } from './model';
import type { TplEditor } from './tplEditor';

type Change = (fn: (d: StudioDoc) => StudioDoc, coalesce?: string) => void;

export interface StudioClipboardDeps {
  latest: RefObject<StudioDoc>;
  screen: string;
  selection: readonly string[];
  /** 菜单页上现在是哪一页（嵌在某一页的图片贴到这一页） */
  pageKey: string | null;
  /** 在「版式」里（2026-12-19）：贴上的图、字钉到正在改的这一页 / 这一种版式；不在「版式」里（或在改顶栏）为空 */
  pin?: NodePin | null;
  tpl: TplEditor;
  change: Change;
  /** 普通画布贴上：换掉版面（记一步）、选中贴上的 */
  set: (doc: StudioDoc) => void;
  select: (ids: string[]) => void;
}

/** 给回 copy / paste：paste 给回 true 时（贴了或说明了为什么没贴）按键不再往下传 */
export function useStudioClipboard(deps: StudioClipboardDeps) {
  const toast = useToast();
  const nodesRef = useRef<{ nodes: StudioNode[]; screen: string; times: number }>({ nodes: [], screen: '', times: 0 });
  const tplRef = useRef<TplClip | null>(null);
  /** 最后一次复制的是节点还是版式里的块 */
  const lastRef = useRef<'nodes' | 'tpl'>('tpl');
  const depsRef = useRef(deps);
  depsRef.current = deps;
  return useMemo(() => {
    const copyTemplate = () => {
      const { latest, tpl } = depsRef.current;
      if (!tpl.slot || tpl.state) return;
      const r = copyTemplatePicks(latest.current, tpl);
      if (!r) return;
      tplRef.current = r.clip;
      toast({ tone: 'success', title: `复制了 ${r.note}`, body: '选中要套用的块（或换一页、换一种版式）按 Ctrl / ⌘ + V；没选中贴到同一块。' });
    };
    const pasteTemplate = (): boolean => {
      const { latest, tpl, change } = depsRef.current;
      if (!tplRef.current || tpl.state) return false;
      const r = pasteTemplatePicks(latest.current, tpl, tplRef.current, change);
      if (r.pasted) toast({ tone: 'success', title: `贴上了 ${r.pasted} 项`, body: r.note ? `没贴的：${r.note}` : '不对的话 Ctrl / ⌘ + Z 撤销。' });
      // 贴回了它自己（2026-12-19 第 6 条）：原来也说「贴上了」，画布上什么都没变。说清楚这里的粘贴是什么、要多一份怎么办
      else if (r.same.length)
        toast({
          tone: 'info',
          title: `「${r.same[0]}」已经是复制的那个样子`,
          body: '菜的照片、菜名价格跟着菜走，这里的粘贴是把样子套到另一块上：先点选别的同一类的块，再按 Ctrl / ⌘ + V。要多一张图、多一段字，用左边的「新增图片」「新增文字」——它们复制粘贴出来是新的一份，能拖到任意位置。',
        });
      else toast({ tone: 'error', title: '没有可以贴的', body: r.note || '选中同一类的块（照片贴照片、文字贴文字）再贴。' });
      return true;
    };
    const copyNodes = () => {
      const { latest, screen, selection } = depsRef.current;
      const nodes = selection.map((id) => findNode(latest.current, screen, id)?.node).filter((n): n is StudioNode => !!n);
      const ok = nodes.filter((n) => n.type !== 'block');
      if (!nodes.length) return;
      if (!ok.length) {
        toast({ tone: 'error', title: '功能块不能复制', body: '平板要用的功能块一屏只有一个；要再来一份可以复制里面的字、图、框。' });
        return;
      }
      nodesRef.current = { nodes: ok.map((n) => structuredClone(n)), screen, times: 0 };
      toast({ tone: 'success', title: `复制了 ${ok.length} 个`, body: ok.length < nodes.length ? '选中的功能块没复制（一屏只有一个）。' : 'Ctrl / ⌘ + V 贴上；换一屏贴放在原来的位置。' });
    };
    const pasteNodesNow = (): boolean => {
      const { latest, screen, pageKey, set, select } = depsRef.current;
      const clip = nodesRef.current;
      if (!clip.nodes.length) return false;
      const times = clip.screen === screen ? clip.times + 1 : 0;
      const r = pasteNodes(latest.current, screen, clip.nodes, { offset: times * 16, pageKey: screen === 'menu' ? pageKey : null, pin: depsRef.current.pin ?? undefined });
      if (!r.ids.length) {
        toast({ tone: 'error', title: '这一屏放不下更多了', body: `一屏最多 ${STUDIO_LIMITS.nodesPerScreen} 个，先删掉一些。` });
        return true;
      }
      nodesRef.current = { ...clip, screen, times };
      set(r.doc);
      select(r.ids);
      return true;
    };
    // 「版式」里（2026-12-19）：选中的是新增的图、字时复制粘贴的是它们（新的一份，能拖到任意位置）；选中的是版式里的块时照旧套样子。
    // 粘贴跟着最后一次复制的是哪一种
    return {
      copy: (tplMode: boolean) => {
        const nodes = !tplMode || depsRef.current.selection.length > 0;
        lastRef.current = nodes ? 'nodes' : 'tpl';
        return nodes ? copyNodes() : copyTemplate();
      },
      paste: (tplMode: boolean) => (!tplMode || (lastRef.current === 'nodes' && depsRef.current.pin) ? pasteNodesNow() : pasteTemplate()),
    };
  }, [toast]);
}
