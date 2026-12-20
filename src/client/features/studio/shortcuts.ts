// 工作台的快捷键（照 Figma 的习惯）。从 StudioPage 里拆出来（那个文件已经很长）。
// 2026-12-19（《工作台优化需求》第 4–6 条，docs/EMENU_STUDIO_1219.md）：「版式」里选中了新增的图片、文字时，
// 复制粘贴、再制、删除、方向键、Esc 照普通画布（它们就是版面里的节点）；选中的是版式里的块时照旧。

import { useEffect, type RefObject } from 'react';
import type { StudioDoc, StudioNode, StudioSurfaceDef } from '@shared/studio';
import { deleteTemplatePicks } from './editActions';
import { isEditable } from './focus';
import { makeEllipse, makeFrame, makeRect, makeText } from './model';
import type { TplEditor } from './tplEditor';

export interface StudioShortcutDeps {
  /** 开着弹窗：快捷键都不管 */
  blocked: boolean;
  history: { undo: () => void; redo: () => void };
  save: () => unknown;
  tplMode: boolean;
  tpl: TplEditor;
  latest: RefObject<StudioDoc>;
  change: (fn: (d: StudioDoc) => StudioDoc, coalesce?: string) => void;
  clip: { copy: (tplMode: boolean) => void; paste: (tplMode: boolean) => boolean };
  selection: readonly string[];
  setSelection: (ids: string[]) => void;
  def: StudioSurfaceDef;
  phone: boolean;
  insert: (node: StudioNode) => void;
  makeComponent: (id: string) => void;
  duplicateSelection: () => void;
  deleteSelection: () => void;
  nudge: (dx: number, dy: number) => void;
}

const arrow = (e: KeyboardEvent): [number, number] => {
  const step = e.shiftKey ? 10 : 1;
  return [e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0, e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0];
};

export function useStudioShortcuts(d: StudioShortcutDeps): void {
  const { blocked, history, save, tplMode, tpl, latest, change, clip, selection, setSelection, def, phone, insert, makeComponent, duplicateSelection, deleteSelection, nudge } = d;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (blocked || isEditable(document.activeElement)) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') {
        e.preventDefault();
        if (e.shiftKey) history.redo();
        else history.undo();
      } else if (mod && k === 'y') {
        e.preventDefault();
        history.redo();
      } else if (mod && k === 's') {
        e.preventDefault();
        void save();
      } else if (mod && (k === 'c' || k === 'v') && !(tplMode && (e.shiftKey || e.altKey))) {
        // 复制粘贴（clipboard.ts）：普通画布是选中的节点；「版式」里是选中的块与元素（套样子），或选中的新增图片、文字（新的一份）
        if (k === 'c') clip.copy(tplMode);
        else if (clip.paste(tplMode)) e.preventDefault();
      } else if (tplMode && !selection.length) {
        // 改卡片模板时：方向键挪选中的一块，Esc 取消选中，Delete 删掉（藏起来）选中的全部（2026-12-12，与右边「删除」一样）；
        // 别的快捷键（插入、再制）不管
        if ((e.key === 'Delete' || e.key === 'Backspace') && tpl.slot && !tpl.state) {
          e.preventDefault();
          deleteTemplatePicks(latest.current, tpl, change);
        } else if (e.key.startsWith('Arrow') && tpl.slot) {
          e.preventDefault();
          tpl.nudge(...arrow(e));
        } else if (e.key === 'Escape') {
          // Esc：选中了元素先回到整块，再按一次取消选中
          if (tpl.part) tpl.setPart(null);
          else tpl.select(null);
        }
      } else if (mod && e.altKey && e.code === 'KeyK') {
        // 存成组件（照 Figma）；「版式」里新增的图、字不存
        e.preventDefault();
        if (selection.length === 1 && !tplMode) makeComponent(selection[0]!);
      } else if (mod && k === 'd') {
        e.preventDefault();
        duplicateSelection();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selection.length) {
          e.preventDefault();
          deleteSelection();
        }
      } else if (e.key.startsWith('Arrow')) {
        if (!selection.length) return;
        e.preventDefault();
        nudge(...arrow(e));
      } else if (e.key === 'Escape') {
        setSelection([]);
      } else if (!mod && !e.altKey && !tplMode) {
        const cx = def.size.w / 2;
        const cy = def.size.h / 2;
        const t = def.tokens;
        if (k === 't') insert(makeText(cx - 160, cy - 20, undefined, t, phone ? 16 : 24));
        else if (k === 'r') insert(makeRect(cx - 100, cy - 60, t));
        else if (k === 'o') insert(makeEllipse(cx - 60, cy - 60, t));
        else if (k === 'f') insert(makeFrame(cx - 160, cy - 100, t, phone ? 'column' : undefined));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [blocked, history, save, selection, setSelection, def, phone, deleteSelection, nudge, insert, tplMode, tpl, makeComponent, change, clip, latest, duplicateSelection]);
}
