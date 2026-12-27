// 选物料、选供应商的按钮（店主 2026-12-27「选择商品和供应商的也需要按照员工搜索这种支持分大小类去选中或手动输入搜索」）：
// 一个像下拉框的按钮，点开是弹窗，里面是 ItemBrowser（搜，或大类、小类一级一级点）；点一样就选上、弹窗关掉。
//   · MaterialSelect、SupplierSelect：表单里、筛选条上选一样，替掉原生下拉。
//   · ItemPickDialog：只要那个弹窗的（物料搜索框旁边的「按分类选」）。
// 供应链里选物料、选供应商都用它们，不用原生下拉把几千样列出来（docs/DESIGN.md「公共部件」）。

import { useMemo, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { pickNote, type PickableItem, type PickKind } from '../lib/pickGroups';
import { ItemBrowser, type ItemBrowserProps } from './ItemBrowser';
import { Dialog } from './Overlay';
import { PickButton, PickedBar, type PickButtonProps } from './PickButton';
import { Button } from './ui';

const NAMES: Record<PickKind, string> = { materials: '物料', suppliers: '供应商' };

export function ItemPickDialog<T extends PickableItem>({
  open,
  onClose,
  title,
  top,
  onPick,
  ...browser
}: ItemBrowserProps<T> & {
  open: boolean;
  onClose: () => void;
  title?: string;
  /** 搜索框上面的（现在选的是谁、不选了） */
  top?: ReactNode;
}) {
  return (
    <Dialog open={open} onClose={onClose} title={title ?? `选${NAMES[browser.kind]}`} description="直接搜，或者一级一级点：大类、小类、再选" width="max-w-3xl">
      <div className="space-y-3" data-testid={browser.testId && `${browser.testId}-dialog`}>
        {top}
        <ItemBrowser
          {...browser}
          onPick={(item) => {
            // 先关弹窗（光标还给原来的地方）再告诉外面选了谁：外面接着把光标放进数量框的，不会被抢回来
            flushSync(onClose);
            onPick(item);
          }}
        />
      </div>
    </Dialog>
  );
}

export interface ItemPickerProps<T extends PickableItem> extends PickButtonProps, Pick<ItemBrowserProps<T>, 'start' | 'own' | 'reasonOf' | 'extraOf'> {
  /** 选中的编号；0 或空为没选 */
  value: number | string | null | undefined;
  /** undefined = 名单还没取到 */
  items: readonly T[] | undefined;
  /** 选了哪一样；清掉时编号是 0、没有第二个参数（给了 emptyText 才清得掉） */
  onChange: (id: number, item?: T) => void;
  /** 没选时按钮上的灰字 */
  placeholder?: string;
  /** 可以不选的：不选叫什么（「全部供应商」「不指定」），弹窗里也用它清掉；没给 placeholder 时按钮上就写它 */
  emptyText?: string;
  /** 弹窗标题 */
  title?: string;
  /** 选中的不在名单里（停用了）时按钮上写什么 */
  missingText?: string | null;
  /** 名单之外的一种选法（收货单的「自购」）：选着时按钮上写它 */
  other?: { text: string; on: boolean; onPick: () => void };
}

function ItemPicker<T extends PickableItem>({
  kind,
  value: raw,
  items,
  onChange,
  placeholder,
  emptyText,
  title,
  missingText,
  other,
  start,
  own,
  reasonOf,
  extraOf,
  testId,
  ...button
}: ItemPickerProps<T> & { kind: PickKind }) {
  const [open, setOpen] = useState(false);
  const what = NAMES[kind];
  const value = Number(raw) || 0;
  const chosen = useMemo(() => (value ? items?.find((i) => i.id === value) : undefined), [items, value]);
  const sub = chosen && [chosen.code, kind === 'materials' && pickNote(chosen)].filter(Boolean).join(' · ');
  const chosenText = other?.on ? other.text : chosen ? chosen.name : value ? missingText || (items ? `${what} #${value}（已停用或不在名单里）` : `正在取${what}…`) : null;
  const close = () => setOpen(false);
  const pick = (id: number, item?: T) => {
    onChange(id, item);
    close();
  };
  return (
    <>
      <PickButton
        {...button}
        shown={chosenText ?? placeholder ?? emptyText ?? `选${what}`}
        sub={sub}
        faint={!chosenText && !!(placeholder || !emptyText)}
        value={value || ''}
        onOpen={() => setOpen(true)}
        testId={testId}
      />
      <ItemPickDialog
        open={open}
        onClose={close}
        title={title}
        kind={kind}
        items={items}
        value={value || null}
        onPick={(item) => onChange(item.id, item)}
        start={start}
        own={own}
        reasonOf={reasonOf}
        extraOf={extraOf}
        testId={testId}
        top={
          <>
            {emptyText && chosenText && <PickedBar text={chosenText} sub={sub} clearText={emptyText} onClear={() => pick(0)} testId={testId && `${testId}-clear`} />}
            {other && !other.on && (
              <Button
                variant="secondary"
                onClick={() => {
                  other.onPick();
                  close();
                }}
                data-testid={testId && `${testId}-other`}
              >
                {other.text}
              </Button>
            )}
          </>
        }
      />
    </>
  );
}

export const MaterialSelect = <T extends PickableItem>(props: ItemPickerProps<T>) => <ItemPicker kind="materials" {...props} />;
export const SupplierSelect = <T extends PickableItem>(props: ItemPickerProps<T>) => <ItemPicker kind="suppliers" {...props} />;
