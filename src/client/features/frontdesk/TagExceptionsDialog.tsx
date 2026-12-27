// 手牌待处理（店主 2026-12-27，docs/GUEST_PENDING.md；原 8.2.27「异常手牌」并了「锁牌 / 解锁」）：要找回的（挂失、未交回，带当时的客人）在前、算进数字，
// 手动锁的、维修中、暂停使用的在下面、不算。↑↓ 选一行、回车写原因找回 / 解锁（前厅部负责人及以上）；「登记锁牌」打开锁牌对话框；
// 「已处理」按天看谁找回的、什么原因。用得少，按需加载。
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { TAG_EXCEPTION_LABELS, type TagException, type TagExceptionKind } from '@shared/frontdesk';
import { UNLOCK_PERMISSIONS, type TagHandledRow } from '@shared/guest-pending';
import { api } from '../../lib/api';
import { useKeyedSubmit } from '../../lib/useSubmit';
import { useListKeys } from '../../lib/keymap';
import { useCan } from '../../lib/session';
import { cn, formatDateTime } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog, DialogActions } from '../../components/Overlay';
import { ReasonDialog } from '../../components/ReasonDialog';
import { Button, Kbd, Notice, Segmented, Skeleton } from '../../components/ui';
import { HandledDays } from './HandledDays';
import { ZoneChip } from './parts';

export const tagExceptionsKey = ['frontdesk', 'tag-exceptions'] as const;

const TONE: Record<TagExceptionKind, string> = {
  lost: 'bg-clay text-paper',
  unreturned: 'bg-yuzu-soft text-yuzu-deep',
  locked: 'bg-paper-2 text-ink-2',
  repair: 'bg-paper-2 text-ink-2',
  paused: 'bg-paper-2 text-ink-3',
};
const toRecover = (t: TagException) => t.kind === 'lost' || t.kind === 'unreturned';
/** 锁着的才能在这里解；维修中、暂停使用的不是锁，修好了、恢复使用在「柜况」页改 */
const isLocked = (t: TagException) => toRecover(t) || t.kind === 'locked';
const verb = (t: TagException) => (toRecover(t) ? '找回' : '解锁');
const RECOVER_REASONS = ['客人送回来了', '更衣区找到了', '前台找到了'];
const UNLOCK_REASONS = ['修好了', '换了新牌', '锁错了'];

export function TagExceptionsDialog({ open, onClose, onRegister, onDone }: { open: boolean; onClose: () => void; onRegister: () => void; onDone: (message: string) => void }) {
  const can = useCan();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: tagExceptionsKey, queryFn: () => api.get<{ tags: TagException[] }>('/api/frontdesk/tag-exceptions'), enabled: open });
  const all = q.data?.tags ?? [];
  const missing = all.filter(toRecover);
  const others = all.filter((t) => !toRecover(t));
  const list = [...missing, ...others];
  const { busy, error, setError, submit } = useKeyedSubmit<number>();
  const canUnlock = UNLOCK_PERMISSIONS.some((p) => can(p));
  const [tab, setTab] = useState<'open' | 'done'>('open');
  const [asking, setAsking] = useState<TagException | null>(null);
  const ask = (t: TagException | undefined) => {
    if (!t || !canUnlock || !isLocked(t) || busy !== null) return;
    setError(null);
    setAsking(t);
  };
  const keys = useListKeys(list.length, (i) => ask(list[i]));
  const recover = async (t: TagException, reason: string) => {
    await submit(t.tagId, async () => {
      await api.post(`/api/frontdesk/tags/${t.tagId}/unlock`, { reason });
      await qc.invalidateQueries({ queryKey: tagExceptionsKey });
      setAsking(null);
      onDone(toRecover(t) ? `手牌 ${t.code} 已找回，可以再发` : `手牌 ${t.code} 已解锁，可以再发`);
    });
  };
  const row = (t: TagException, i: number) => (
    <li
      key={t.tagId}
      role="option"
      aria-selected={i === keys.active}
      onMouseEnter={() => keys.setActive(i)}
      className={cn('flex items-center gap-2 px-3 py-2', i === keys.active && 'bg-pine-soft/50')}
      data-testid={`tag-exception-${t.code}`}
      data-kind={t.kind}
    >
      <b className="num w-14 text-[15px]">{t.code}</b>
      <ZoneChip zone={t.zone} />
      <span className={cn('shrink-0 rounded-full px-2 py-px text-[12px] font-bold', TONE[t.kind])}>{TAG_EXCEPTION_LABELS[t.kind]}</span>
      <span className="min-w-0 flex-1 text-[13px] text-ink-2">
        <span className="block truncate">{t.guest ? `最后一位 ${t.guest.name}${t.guest.checkedOutAt ? ` · ${formatDateTime(t.guest.checkedOutAt)} 结账` : ''}` : (t.reason ?? '')}</span>
        <span className="block truncate text-[12px] text-ink-3">
          {t.guest && t.reason ? `${t.reason} · ` : ''}
          {t.byName ?? ''}
          {t.at ? ` ${formatDateTime(t.at)}` : ''}
        </span>
      </span>
      {canUnlock && isLocked(t) && (
        <Button size="sm" variant="secondary" loading={busy === t.tagId} onClick={() => ask(t)} data-testid={`tag-recover-${t.code}`}>
          {verb(t)}
        </Button>
      )}
    </li>
  );

  return (
    <>
      <Dialog
        open={open && !asking}
        onClose={busy !== null ? () => {} : onClose}
        title="手牌待处理"
        description="找回了点「找回」，修好了点「解锁」，都要写原因。交班时一并交接"
        footer={
          <DialogActions onCancel={onClose} cancelText="关闭" icon={<Lock className="size-4" />} onClick={onRegister} data-testid="tag-exceptions-register">
            登记锁牌
          </DialogActions>
        }
      >
        <Segmented
          value={tab}
          onChange={setTab}
          ariaLabel="手牌待处理"
          options={[
            { value: 'open', label: '待处理' },
            { value: 'done', label: '已处理' },
          ]}
        />
        {tab === 'done' ? (
          <HandledDays<TagHandledRow>
            kind="tag-handled"
            empty="这一天没有找回、解锁的手牌。"
            item={(r) => ({ key: r.id, tagCode: r.tagCode, who: r.recovered ? '找回' : '解锁', why: r.lockReason ?? '锁的时候没写原因', how: r.reason ?? '没写原因', byName: r.byName, at: r.at })}
          />
        ) : (
          <div tabIndex={0} onKeyDown={keys.onKeyDown} className="mt-3 outline-none" data-autofocus data-testid="tag-exceptions">
            {q.isPending ? (
              <Skeleton className="h-24" />
            ) : q.isError && !q.data ? (
              <LoadFailed title="锁着的手牌没有取回来" onRetry={() => void q.refetch()} />
            ) : (
              <>
                <h3 className="text-[13.5px] font-bold">
                  要找回的 <span className="num">{missing.length}</span> 张
                </h3>
                {missing.length === 0 ? (
                  <p className="py-3 text-[13px] text-ink-3">没有要找回的手牌</p>
                ) : (
                  <ul className="mt-1.5 divide-y divide-line rounded-[12px] border border-line" role="listbox" aria-label="要找回的手牌">
                    {missing.map((t, i) => row(t, i))}
                  </ul>
                )}
                {others.length > 0 && (
                  <>
                    <h3 className="mt-4 text-[13.5px] font-bold">
                      锁定、维修、停用 <span className="num">{others.length}</span> 张 <span className="font-normal text-ink-3">不算进数字</span>
                    </h3>
                    <ul className="mt-1.5 divide-y divide-line rounded-[12px] border border-line" role="listbox" aria-label="锁定、维修、停用的手牌">
                      {others.map((t, i) => row(t, missing.length + i))}
                    </ul>
                  </>
                )}
              </>
            )}
            {!canUnlock && list.length > 0 && <Notice tone="info" title="找回、解锁由前厅部负责人办。丢牌、没交回的，你可以先登记" className="mt-3" />}
            {canUnlock && list.length > 0 && (
              <p className="mt-3 flex items-center gap-1.5 text-[12.5px] text-ink-3 nokeys:hidden">
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd> 选 · <Kbd>Enter</Kbd> 写原因 · 维修中、暂停使用的在「柜况」页改
              </p>
            )}
          </div>
        )}
      </Dialog>
      <ReasonDialog
        open={!!asking}
        title={asking ? `${verb(asking)} ${asking.code}` : ''}
        description={asking ? `${TAG_EXCEPTION_LABELS[asking.kind]}${asking.reason ? `（${asking.reason}）` : ''}；写完原因，这张牌就能再发给客人` : ''}
        extra={error ? <Notice tone="error" title={error} /> : undefined}
        confirmLabel={asking ? verb(asking) : '解锁'}
        reasons={asking && toRecover(asking) ? RECOVER_REASONS : UNLOCK_REASONS}
        busy={busy !== null}
        testId="tag-unlock"
        onClose={() => setAsking(null)}
        onConfirm={(reason) => asking && void recover(asking, reason)}
      />
    </>
  );
}
