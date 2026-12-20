// 右边属性栏最上面的「删除」「撤回」（店主 2026-12-11《品牌部电子菜单工作台需求汇总》第 2 条，docs/EMENU_STUDIO_1211.md 第 2 节）：
// 编辑的时候不用记快捷键，选中一个元素点「删除」，改错了点「撤回」（与顶栏的撤销、⌘/Ctrl+Z 同一个，一步一步往回退）。
//
// 删除（店主 2026-12-12 转来《品牌部工作台优化需求》第 2 条：删掉工作台里选中的全部元素，任何元素都能删，docs/EMENU_STUDIO_1212.md 第 3、4 节）：
//   · 普通画布：删选中的几块（与 Delete 键一样）；平板要用的功能块（版权行、待确认提示、菜单页、顶栏……）不真删，是藏起来，图层里点眼睛显示回来；
//   · 卡片模板（菜单页的版式、顶栏）：菜单页的块与元素是代码里登记的、不能真的删——「删除」就是把选中的全部藏起来（与「藏起来」勾选一样，
//     这一页或整种版式，照上面「改到哪」；Ctrl / ⌘ 多选的几项一起），藏了的在画布上画成虚线框、点它在右边取消。
//     菜名、价格、加号、顶栏的字标、分类、图标、手牌也能藏（原来藏不掉，WT4 / FE7）；Delete 键也是这样。

import { Trash2, Undo2 } from 'lucide-react';
import { copyPicks, editSlot, emenuTemplate, effectiveOverride, pastePicks, resolveSlot, setPartFlags, type StudioDoc, type TplClip } from '@shared/studio';
import { Button } from '../../components/ui';
import { pickLabel, picksOf } from './pickAlign';
import { splitPick, type TplEditor } from './tplEditor';

type Change = (fn: (d: StudioDoc) => StudioDoc, coalesce?: string) => void;

/** 卡片模板里选中的这一项还要不要藏：要藏给 null，不用（已经藏了、不在这种版式里）给原因 */
function hideBlocked(d: StudioDoc, tpl: Pick<TplEditor, 'scope' | 'layout'>, id: string): string | null {
  const { slot, part } = splitPick(id);
  const def = emenuTemplate(tpl.layout)?.slots.find((x) => x.key === slot);
  if (!def) return '不在这种版式里';
  const s = resolveSlot(def, effectiveOverride(d, tpl.scope, slot));
  // 整块已经藏了：里面的元素跟着看不见，不用再藏
  if (s.hidden) return '已经藏起来了';
  if (part) return s.parts?.[part]?.hidden ? '已经藏起来了' : null;
  return null;
}

function hidePick(d: StudioDoc, tpl: Pick<TplEditor, 'scope' | 'layout'>, id: string): StudioDoc {
  const { slot, part } = splitPick(id);
  return editSlot(d, tpl.scope, slot, (o) => (part ? setPartFlags(o, part, { hidden: true }) : { ...o, hidden: true }));
}

/** 卡片模板里选中的几项（Ctrl / ⌘ 多选的一起）哪些要藏：已经藏了的去掉 */
export function templateDeletable(d: StudioDoc, tpl: Pick<TplEditor, 'scope' | 'layout' | 'slot' | 'part' | 'extra'>): string[] {
  return picksOf(tpl).filter((id) => !hideBlocked(d, tpl, id));
}

/** 卡片模板里删掉选中的全部（藏起来）；没有要藏的给 false。右边「删除」与 Delete 键都用它 */
export function deleteTemplatePicks(d: StudioDoc, tpl: TplEditor, onChange: Change): boolean {
  const ids = templateDeletable(d, tpl);
  if (!ids.length) return false;
  onChange((doc) => ids.reduce((acc, id) => hidePick(acc, tpl, id), doc));
  tpl.select(null);
  return true;
}

/**
 * 版式里复制（店主 2026-12-15《工作台优化需求》第 1 条，docs/EMENU_STUDIO_1215.md 第 2 节）：选中的（连同加选的）各项；
 * 给回复制下来的与一句说明（没选中给 null）
 */
export function copyTemplatePicks(d: StudioDoc, tpl: TplEditor): { clip: TplClip; note: string } | null {
  const picks = picksOf(tpl);
  const clip = copyPicks(d, tpl.scope, picks);
  if (!clip) return null;
  const names = clip.items.map((it) => pickLabel(clip.layout, it.part ? `${it.slot}/${it.part}` : it.slot));
  return { clip, note: names.length > 3 ? `${names.slice(0, 3).join('、')} 等 ${names.length} 项` : names.join('、') };
}

/**
 * 版式里粘贴：贴到选中的（没选中贴到同一编号），改到哪照右边「改到哪」。给回贴上了几项、没贴的说明；贴上了的选中。
 * same（2026-12-19）：贴了也没变化的那几项的名字（已经是复制的那个样子）
 */
export function pasteTemplatePicks(d: StudioDoc, tpl: TplEditor, clip: TplClip, onChange: Change): { pasted: number; note: string; same: string[] } {
  const r = pastePicks(d, tpl.scope, clip, picksOf(tpl));
  if (r.pasted.length) {
    onChange(() => r.doc);
    if (!tpl.slot) {
      r.pasted.forEach((id, i) => {
        const { slot, part } = splitPick(id);
        tpl.select(slot, { part, add: i > 0 });
      });
    }
  }
  const why = r.skipped.map((x) => `${pickLabel(tpl.layout, x.id)}：${x.why}`);
  return { pasted: r.pasted.length, note: why.length > 3 ? `${why.slice(0, 3).join('；')}……` : why.join('；'), same: r.same.map((id) => pickLabel(tpl.layout, id)) };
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
    const ok = templateDeletable(doc, tpl);
    canDelete = ok.length > 0;
    why = !picks.length
      ? '先在画布上点选一个元素或一块（按住 Ctrl / ⌘ 点可以多选，一起删）'
      : canDelete
        ? `删掉选中的${picks.length > 1 ? ` ${ok.length} 项` : ''}（藏起来；与 Delete 键一样）：画布上画成虚线框，点它在右边取消「藏起来」`
        : '选中的已经藏起来了：在右边取消「藏起来」能拿回来';
    remove = () => void deleteTemplatePicks(doc, tpl, onChange);
  } else {
    canDelete = selection.length > 0;
    why = canDelete ? '删掉选中的（与 Delete 键一样；平板要用的功能块删除就是藏起来，图层里点眼睛显示回来）' : '先在画布上点选一块';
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
