// 房型的点单开关（8.2.37，店主 2026-11-30《房态中心改造》第六项；从 RoomCategoriesCard 拆出来，店主 2026-12-10 改成树状页）：
// 每个房型开放哪几样点单（餐饮、水吧、果吧），按房型批量设，单间可覆盖（比如某间足浴房临时关掉）；没设为默认
// （升级前的样子：水吧、果吧开，餐饮只足浴房开）。只管新下的单，已挂未结的照常结账。

import type { RoomCategoriesAdmin, RoomCategory } from '@shared/room-center';
import { DEFAULT_ORDER_ROOMS_TEXT, defaultOrderSwitches, effectiveOrderSwitches, ORDER_SWITCH_LABELS, ORDER_SWITCHES, type OrderSwitch } from '@shared/room-orders';
import { api } from '../../lib/api';
import { cn } from '../../lib/utils';
import { DishManageLink } from '../../components/DishManageLink';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Notice } from '../../components/ui';
import { useSaving } from './useSaving';

/** 房型这一行写的点单开关：设了的列出来，没设的写「默认」 */
export function switchText(c: RoomCategory): string {
  if (c.orderOutlets === null) {
    const all = [...new Set(c.businessTypes.flatMap(defaultOrderSwitches))];
    // 按房号直接管房间的房型（没选业态）：默认跟着每间房自己的业态，不写空括号
    if (all.length === 0) return '默认（跟着每间房的业态）';
    return `默认（${ORDER_SWITCHES.filter((o) => all.includes(o))
      .map((o) => ORDER_SWITCH_LABELS[o])
      .join('、')}${all.includes('restaurant') ? '；餐饮只足浴房' : ''}）`;
  }
  return c.orderOutlets.length ? c.orderOutlets.map((o) => ORDER_SWITCH_LABELS[o]).join('、') : '都关了';
}

/** 三个开关（餐饮、水吧、果吧） */
function SwitchBoxes({ value, onChange, disabled, testId }: { value: OrderSwitch[]; onChange: (v: OrderSwitch[]) => void; disabled?: boolean; testId: string }) {
  return (
    <span className="flex flex-wrap gap-1.5" role="group" aria-label="点单开关">
      {ORDER_SWITCHES.map((o) => {
        const on = value.includes(o);
        return (
          <button
            key={o}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onChange(on ? value.filter((x) => x !== o) : ORDER_SWITCHES.filter((x) => x === o || value.includes(x)))}
            className={cn(
              'tap relative inline-flex h-9 items-center rounded-full border px-3 text-[13px] font-semibold disabled:opacity-50',
              on ? 'border-pine bg-pine-soft text-pine' : 'border-line-strong text-ink-3 line-through',
            )}
            data-testid={`${testId}-${o}`}
          >
            {ORDER_SWITCH_LABELS[o]}
          </button>
        );
      })}
    </span>
  );
}

/**
 * 点单开关（8.2.37 第六项）：上面按房型批量设（或恢复默认），下面这个房型里的每一间可以单独覆盖（跟房型 / 单独设）。
 * 点一下就保存；关掉以后这些房间的卡片、点单面板不出对应入口，新单也下不了（服务端拦）；已挂未结的照常结账
 */
export function OrderSwitchDialog({ admin, category, onClose, onSaved }: { admin: RoomCategoriesAdmin; category: RoomCategory; onClose: () => void; onSaved: (d: RoomCategoriesAdmin) => void }) {
  const toast = useToast();
  const { busy, error, run } = useSaving();
  const send = (fn: () => Promise<RoomCategoriesAdmin>, ok: string) =>
    run(async () => {
      onSaved(await fn());
      toast({ tone: 'success', title: ok });
    });
  const saveCategory = (outlets: OrderSwitch[] | null) =>
    send(
      () => api.put<RoomCategoriesAdmin>(`/api/admin/room-categories/${category.id}/order-outlets`, { outlets }),
      outlets === null ? `「${category.name}」的点单开关恢复默认` : `「${category.name}」的点单开关已保存`,
    );
  const saveRoom = (spaceId: number, code: string, outlets: OrderSwitch[] | null) =>
    send(() => api.put<RoomCategoriesAdmin>(`/api/admin/room-categories/spaces/${spaceId}/order-outlets`, { outlets }), outlets === null ? `${code} 改回跟房型` : `${code} 的点单开关已保存`);
  const rooms = category.source === 'hotel' ? [] : admin.spaces.filter((sp) => sp.categoryId === category.id);
  const catValue = category.orderOutlets ?? [...new Set(category.businessTypes.flatMap(defaultOrderSwitches))];
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      width="max-w-2xl"
      title={`点单开关 · ${category.name}`}
      description="开放哪几样点单：关掉的，房态卡片与点单面板不出这个入口、新单也下不了；已挂未结的照常结账。点一下就保存。"
      footer={
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          关闭
        </Button>
      }
    >
      <div className="space-y-4" data-testid="order-switch-dialog">
        <section className="space-y-2 rounded-lg border border-line p-3">
          <div className="flex flex-wrap items-center gap-2">
            <b className="flex-1 text-[14px]">整个房型</b>
            {category.orderOutlets === null ? (
              <Badge tone="neutral">默认</Badge>
            ) : (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void saveCategory(null)} data-testid="order-switch-category-reset">
                恢复默认
              </Button>
            )}
          </div>
          <SwitchBoxes value={catValue} disabled={busy} onChange={(v) => void saveCategory(v)} testId="order-switch-category" />
          {category.orderOutlets === null && <p className="text-[12.5px] text-ink-3">默认：{DEFAULT_ORDER_ROOMS_TEXT}开放餐饮、水吧、果吧，其他房型默认关闭。</p>}
          {/* 原来「房态点单能点的分类」删了，这里只管开不开（docs/DISH_SKU_MATRIX.md 第 3.1 节） */}
          <p className="text-[12.5px] text-ink-3" data-testid="order-switch-dishes">
            这里只管开不开。水吧、果吧在房间里能点哪些菜，看菜品表勾没勾「其他包房」。
            <DishManageLink from="点单开关" zone="rooms" className="ml-1" />
          </p>
        </section>
        {rooms.length > 0 && (
          <section className="space-y-2">
            <b className="text-[14px]">单间覆盖</b>
            <ul className="divide-y divide-line/70 rounded-lg border border-line" data-testid="order-switch-rooms">
              {rooms.map((sp) => {
                const own = sp.orderOutlets !== null;
                const value = effectiveOrderSwitches(category.orderOutlets, sp.orderOutlets, sp.businessType);
                return (
                  <li key={sp.spaceId} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]" data-testid={`order-switch-room-${sp.code}`}>
                    <span className="num w-16 font-bold">{sp.code}</span>
                    <span className="min-w-0 flex-1 truncate text-ink-3">{sp.name}</span>
                    {own ? (
                      <>
                        <SwitchBoxes value={value} disabled={busy} onChange={(v) => void saveRoom(sp.spaceId, sp.code, v)} testId={`order-switch-room-${sp.code}`} />
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void saveRoom(sp.spaceId, sp.code, null)} data-testid={`order-switch-room-${sp.code}-follow`}>
                          跟房型
                        </Button>
                      </>
                    ) : (
                      <>
                        <span className="text-ink-3">跟房型（{value.map((o) => ORDER_SWITCH_LABELS[o]).join('、') || '都关了'}）</span>
                        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void saveRoom(sp.spaceId, sp.code, value)} data-testid={`order-switch-room-${sp.code}-own`}>
                          单独设
                        </Button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}
