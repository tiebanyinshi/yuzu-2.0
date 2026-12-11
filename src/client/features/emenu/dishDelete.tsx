// 后台「电子菜单 → 菜品图文」价格后面的「删除」（店主 2026-12-11《品牌部电子菜单工作台需求汇总》第 3 条，docs/EMENU_STUDIO_1211.md 第 3 节）：
// 先问一句，说清楚删了以后会怎样；只是暂时不卖用菜品弹窗里的「停用」。
// 删菜带菜的版本号：别人刚改过拒绝；没收到结果（断网、服务器出错）时再点一次不会删两遍（删过的会说「已经删掉了」）。

import { useState } from 'react';
import type { EmenuAdmin, EmenuDishAdmin } from '@shared/emenu';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Notice } from '../../components/ui';

export function DishDeleteDialog({ target, data, onClose, apply }: { target: EmenuDishAdmin | null; data: EmenuAdmin; onClose: () => void; apply: (next: EmenuAdmin) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
    setBusy(true);
    setError(null);
    try {
      const next = await api.post<EmenuAdmin & { deleted: { name: string; pages: number; emptiedPages: number } }>(`/api/admin/emenu/dishes/${target.id}/delete`, { version: target.version });
      apply(next);
      toast({
        tone: 'success',
        title: `已删除「${next.deleted.name}」`,
        body: next.deleted.pages
          ? `从 ${next.deleted.pages} 页上撤下${next.deleted.emptiedPages ? `，其中 ${next.deleted.emptiedPages} 页撤空了、一起删掉` : ''}；平板上 15 秒内跟上。`
          : '平板上 15 秒内跟上。',
      });
      close();
    } catch (e) {
      setError(e instanceof UncertainError ? '没收到删除的结果：可能已经删掉了。点「重新载入」看这道菜还在不在，还在的再删一次（不会删两遍）。' : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={!!target}
      onClose={close}
      title={target ? `删除菜品「${target.name}」？` : ''}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={busy}>
            取消
          </Button>
          <Button variant="danger" loading={busy} onClick={remove} data-testid="emenu-admin-dish-delete-go">
            删除
          </Button>
        </>
      }
    >
      {target && (
        <div className="space-y-2.5 text-[14px] leading-relaxed text-ink-2" data-testid="emenu-admin-dish-delete">
          <p>删掉以后，这道菜不再出现在「菜品图文」里，也不能再排进版面；平板上看不到它。</p>
          {pages.length > 0 ? (
            <p>
              它现在排在：{pages.map((p) => `${p.category} 第 ${p.page} 页`).join('、')}——删了从这些页上撤下，那个位置空着
              {pages.some((p) => p.alone) ? '；只放了这一道菜的页一起删掉' : ''}。
            </p>
          ) : (
            <p>它现在没有排在任何一页上。</p>
          )}
          <p>它的价目项目（{target.specs.map((s) => s.itemName).join('、') || '没有'}）空出来，可以放进别的菜；再点「从价目表生成初稿」会给这些项目重新建一道菜。已经下的单、账单不受影响。</p>
          <p className="text-[13px] text-ink-3">只是暂时不卖：点这道菜，在弹窗里把「状态」改成「停用」（平板上标「已下架」、排好的位置留着），以后还能改回「上架」。删除没有撤回。</p>
          {error && <Notice tone="error" title={error} data-testid="emenu-admin-dish-delete-error" />}
        </div>
      )}
    </Dialog>
  );
}
