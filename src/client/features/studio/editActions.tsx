// 右边属性栏最上面的「删除」「撤回」（店主 2026-12-11《品牌部电子菜单工作台需求汇总》第 2 条，docs/EMENU_STUDIO_1211.md 第 2 节）：
// 编辑的时候不用记快捷键，选中一个元素点「删除」，改错了点「撤回」（与顶栏的撤销、⌘/Ctrl+Z 同一个，一步一步往回退）。
//
// 删除：
//   · 普通画布：删选中的几块（与 Delete 键一样；必需的功能块不能删）；
//   · 卡片模板（菜单页的版式、顶栏）：菜单页的块与元素是代码里登记的、不能真的删——「删除」就是把它藏起来（与「藏起来」勾选一样，
//     这一页或整种版式，照上面「改到哪」），藏了的在画布上画成虚线框、点它在右边取消；菜名、价格、加号与顶栏的几块藏不掉（客人要看得到价、点得到）。

import { Trash2, Undo2 } from 'lucide-react';
import { editSlot, EMENU_ALL_TEMPLATES, effectiveOverride, findPartDef, resolveSlot, setPartFlags, slotHideable, type StudioDoc } from '@shared/studio';
import { Button } from '../../components/ui';
import { picksOf } from './pickAlign';
import { splitPick, type TplEditor } from './tplEditor';

type Change = (fn: (d: StudioDoc) => StudioDoc, coalesce?: string) => void;

/** 卡片模板里选中的这一项能不能「删」（藏起来）：能给 null，不能给原因 */
function hideBlocked(d: StudioDoc, tpl: Pick<TplEditor, 'scope' | 'layout'>, id: string): string | null {
  const { slot, part } = splitPick(id);
  const def = EMENU_ALL_TEMPLATES[tpl.layout]?.slots.find((x) => x.key === slot);
  if (!def) return '不在这种版式里';
  const s = resolveSlot(def, effectiveOverride(d, tpl.scope, slot));
  if (part) {
    const pd = findPartDef(def, part);
    if (!pd?.hide) return `「${pd?.label ?? part}」不能删：客人要看得到菜名、价格，点得到加号`;
    return s.parts?.[part]?.hidden ? '已经藏起来了' : null;
  }
  if (!slotHideable(def)) return def.kind === 'text' || def.kind === 'row' ? '一道菜的文字整块不能删：点进去删英文名、介绍这些' : `「${def.label}」不能删（客人要用）`;
  return s.hidden ? '已经藏起来了' : null;
}

function hidePick(d: StudioDoc, tpl: Pick<TplEditor, 'scope' | 'layout'>, id: string): StudioDoc {
  const { slot, part } = splitPick(id);
  return editSlot(d, tpl.scope, slot, (o) => (part ? setPartFlags(o, part, { hidden: true }) : { ...o, hidden: true }));
}

export function EditActions({
  tpl,
  doc,
  selection,
  canUndo,
  onUndo,
  onDeleteNodes,
  onChange,
}: {
  /** 在改卡片模板（看菜的样子时为空） */
  tpl: TplEditor | null;
  doc: StudioDoc;
  /** 普通画布上选中的几块 */
  selection: readonly string[];
  canUndo: boolean;
  onUndo: () => void;
  onDeleteNodes: () => void;
  onChange: Change;
}) {
  let canDelete: boolean;
  let why: string;
  let remove: () => void;
  if (tpl) {
    const picks = picksOf(tpl);
    const ok = picks.filter((id) => !hideBlocked(doc, tpl, id));
    canDelete = ok.length > 0;
    why = !picks.length
      ? '先在画布上点选一个元素或一块'
      : canDelete
        ? `藏起来${ok.length < picks.length ? `（${picks.length - ok.length} 个删不了，留着）` : ''}：画布上画成虚线框，点它在右边取消「藏起来」`
        : hideBlocked(doc, tpl, picks[0]!)!;
    remove = () => {
      onChange((d) => ok.reduce((acc, id) => hidePick(acc, tpl, id), d));
      tpl.select(null);
    };
  } else {
    canDelete = selection.length > 0;
    why = canDelete ? '删掉选中的（与 Delete 键一样；必需的功能块不能删）' : '先在画布上点选一块';
    remove = onDeleteNodes;
  }
  return (
    <div className="mb-3 flex gap-1.5 border-b border-line pb-3" data-testid="studio-edit-actions">
      <Button
        size="sm"
        variant="secondary"
        className="flex-1 hover:text-clay"
        icon={<Trash2 className="size-3.5" />}
        disabled={!canDelete}
        title={why}
        onClick={remove}
        data-testid="studio-edit-delete"
      >
        删除
      </Button>
      <Button
        size="sm"
        variant="secondary"
        className="flex-1"
        icon={<Undo2 className="size-3.5" />}
        disabled={!canUndo}
        title="撤回上一步改动（⌘/Ctrl+Z）"
        onClick={onUndo}
        data-testid="studio-edit-undo"
      >
        撤回
      </Button>
    </div>
  );
}
