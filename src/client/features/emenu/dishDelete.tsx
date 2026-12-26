// 电子菜单的「从平板撤下」（原「菜品图文」里的删菜，店主 2026-12-11《品牌部电子菜单工作台需求汇总》第 3 条；
// 菜品理顺第 2 批 LS11 起改名，从版面「位置」的选菜里点）：先问一句，说清楚撤下以后会怎样。
// 撤下的是平板上的这张卡（各页都拿掉）；菜品管理里的菜不动，点单页照常能点，以后在「位置」里搜到还能再放上去。
// 带卡的版本号：别人刚改过拒绝；没收到结果（断网、服务器出错）时再点一次不会撤两遍（撤过的会说「已经删掉了」）。

import type { EmenuAdmin, EmenuDishAdmin } from '@shared/emenu';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { Dialog, DialogActions } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Notice } from '../../components/ui';

export function DishDeleteDialog({ target, data, onClose, apply }: { target: EmenuDishAdmin | null; data: EmenuAdmin; onClose: () => void; apply: (next: EmenuAdmin) => void }) {
  const toast = useToast();
  const { busy, error, setError, submit } = useSubmit((e) =>
    e instanceof UncertainError ? '没收到撤下的结果：可能已经撤下了。点「重新载入」看这道菜还在不在页上，还在的再撤一次（不会撤两遍）。' : errorMessage(e),
  );
  // 这道菜排在哪几页上（删了从这几页撤下；撤空的页一起删掉）
  const pages = target
    ? data.categories.flatMap((c) =>
        c.pages.flatMap((p, i) => (p.dishIds.includes(target.id) ? [{ category: c.name, page: i + 1, alone: p.dishIds.every((x) => x === null || x === target.id) }] : [])),
      )
    : [];
  const close = () => {
    setError(null);
    onClose();
  };
  const remove = async () => {
    if (!target) return;
    await submit(async () => {
      const next = await api.post<EmenuAdmin & { deleted: { name: string; pages: number; emptiedPages: number } }>(`/api/admin/emenu/dishes/${target.id}/delete`, { version: target.version });
      apply(next);
      toast({
        tone: 'success',
        title: `已从平板撤下「${next.deleted.name}」`,
        body: next.deleted.pages
          ? `从 ${next.deleted.pages} 页上撤下${next.deleted.emptiedPages ? `，其中 ${next.deleted.emptiedPages} 页撤空了、一起删掉` : ''}；平板上 15 秒内跟上。`
          : '平板上 15 秒内跟上。',
      });
      close();
    });
  };
  return (
    <Dialog
      open={!!target}
      onClose={close}
      title={target ? `从平板撤下「${target.name}」？` : ''}
      footer={
        <DialogActions onCancel={close} cancelVariant="secondary" cancelDisabled={busy} variant="danger" loading={busy} onClick={remove} data-testid="emenu-admin-dish-delete-go">
          从平板撤下
        </DialogActions>
      }
    >
      {target && (
        <div className="space-y-2.5 text-[14px] leading-relaxed text-ink-2" data-testid="emenu-admin-dish-delete">
          <p>撤下以后平板上看不到它。菜品管理里的菜不动，点单页照常能点；以后在版面的「位置」里搜到它，还能再放上去。</p>
          {pages.length > 0 ? (
            <p>
              它现在排在：{pages.map((p) => `${p.category} 第 ${p.page} 页`).join('、')}——这些页上的那个位置空着
              {pages.some((p) => p.alone) ? '；只放了这一道菜的页一起删掉' : ''}。
            </p>
          ) : (
            <p>它现在没有排在任何一页上。</p>
          )}
          <p>它会出现在「待上平板」里（{target.specs.map((s) => s.itemName).join('、') || '没有对应的菜'}）。已经下的单、账单不受影响。</p>
          <p className="text-[13px] text-ink-3">只是暂时不卖：在「餐饮 → 菜品管理」里下架（平板上标「已下架」、排好的位置留着），以后再上架。</p>
          {error && <Notice tone="error" title={error} data-testid="emenu-admin-dish-delete-error" />}
        </div>
      )}
    </Dialog>
  );
}
