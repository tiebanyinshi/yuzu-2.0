// 登记锁牌（发卡台「手牌待处理」里打开；解锁、找回在「手牌待处理」，店主 2026-12-27）：用得少，按需加载，不进首屏主包（手牌管理 2026-11-24 腾出首屏预算）

import { useState } from 'react';
import { Lock } from 'lucide-react';
import { normalizeTagCode, TAG_LOCK_KIND_LABELS, uniqueTagMatch, ZONE_LABELS, type BoardTag, type TagLockKind } from '@shared/frontdesk';
import { UNLOCK_PERMISSIONS } from '@shared/guest-pending';
import { api } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { useCan, useReasons } from '../../lib/session';
import { cn } from '../../lib/utils';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { Dialog } from '../../components/Overlay';
import { Button, Field, Input, Notice } from '../../components/ui';
import { ZoneChip } from './parts';

/** 登记锁牌：空闲手牌丢失、损坏、没交回时锁定 */
export function TagLockDialog({
  open,
  tags,
  initialCode,
  initialKind,
  onClose,
  onDone,
}: {
  open: boolean;
  tags: BoardTag[];
  initialCode?: string;
  initialKind?: TagLockKind;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const can = useCan();
  const lockReasons = useReasons('lockReasons');
  const [code, setCode] = useState('');
  const [reason, setReason] = useState('');
  // 8.2.27：挂失 / 未交回进「手牌待处理」、算进数字（记下最后一位结账的客人）；手动锁的列在下面，不算
  const [kind, setKind] = useState<TagLockKind | null>(null);
  const { busy, error, setError, submit } = useSubmit();
  useResetOnOpen(open, () => {
    setCode(initialCode ?? '');
    setReason('');
    setKind(initialKind ?? null);
    setError(null);
  }, [initialCode, initialKind]);

  const c = normalizeTagCode(code);
  const tag = c ? (tags.find((t) => t.code === c) ?? uniqueTagMatch(tags, c)) : null;
  const run = (fn: () => Promise<unknown>, message: string) =>
    submit(async () => {
      await fn();
      onDone(message);
    });

  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title="登记锁牌"
      description="空闲手牌丢失、损坏或柜锁故障时锁定，锁定的牌不能发出。找回或修好以后，在「手牌待处理」里解锁。在店客人的牌请先换牌并勾选「锁定原手牌」"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          {tag?.locked ? null : (
            <Button
              variant="danger"
              size="lg"
              icon={<Lock className="size-4" />}
              loading={busy}
              disabled={!tag || !!tag.visit || reason.trim().length < 2}
              onClick={() =>
                tag &&
                run(
                  () => api.post(`/api/frontdesk/tags/${tag.id}/lock`, { reason: reason.trim(), ...(kind ? { kind } : {}) }),
                  kind ? `手牌 ${tag.code} 已登记${TAG_LOCK_KIND_LABELS[kind]}` : `手牌 ${tag.code} 已锁定`,
                )
              }
              data-testid="tag-lock"
            >
              {kind ? `登记${TAG_LOCK_KIND_LABELS[kind]}` : '锁定'}
              {tag ? ` ${tag.code}` : ''}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <Field label="牌号" htmlFor="tag-lock-code">
          <Input
            id="tag-lock-code"
            value={code}
            onChange={(e) => {
              setCode(normalizeTagCode(e.target.value));
              setError(null);
            }}
            placeholder="如 A023"
            className="num text-[18px] font-bold"
            data-autofocus
            autoComplete="off"
            data-testid="tag-lock-code"
          />
        </Field>
        {c && !tag && <Notice tone="error" title={`没有找到手牌「${c}」，请输入完整牌号`} />}
        {tag && (
          <div className="flex flex-wrap items-center gap-2 text-[13.5px]" data-testid="tag-lock-status">
            <span className="num text-[18px] font-bold">{tag.code}</span>
            <ZoneChip zone={tag.zone} />
            <span className={cn('font-semibold', tag.locked ? 'text-clay' : tag.visit ? 'text-pine' : 'text-ink-2')}>
              {tag.locked ? `已锁定：${tag.lockReason ?? ''}` : tag.visit ? `在店（${tag.visit.memberName ?? (tag.visit.guestLabel || '散客')}）` : `空闲 · ${ZONE_LABELS[tag.zone].title}`}
            </span>
          </div>
        )}
        {tag?.locked && <Notice tone="info" title="这张已经锁着了，到「手牌待处理」里找回或解锁" />}
        {tag?.visit && (
          <Notice tone="warning" title="这张牌上有在店客人，不能直接锁定">
            丢失或损坏时，请在手牌账单里给客人换牌并勾选「锁定原手牌」。
          </Notice>
        )}
        {tag && !tag.locked && !tag.visit && (
          <Field label="类别" hint="挂失、未交回的进「手牌待处理」，记下最后一位结账用这张牌的客人">
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="锁定类别">
              {([null, 'unreturned', 'lost'] as const).map((k) => (
                <button
                  key={k ?? 'manual'}
                  type="button"
                  role="radio"
                  aria-checked={kind === k}
                  onClick={() => setKind(k)}
                  className={cn(
                    'tap relative h-8 rounded-full border px-3 text-[13px] font-semibold',
                    kind === k ? 'border-clay bg-clay-soft text-clay' : 'border-line bg-card text-ink-2 hover:border-line-strong',
                  )}
                  data-testid={`tag-lock-kind-${k ?? 'manual'}`}
                >
                  {k ? TAG_LOCK_KIND_LABELS[k] : '只锁定（损坏、故障）'}
                </button>
              ))}
            </div>
          </Field>
        )}
        {tag && !tag.locked && !tag.visit && (
          <Field label="锁定原因">
            <div className="flex flex-wrap gap-1.5">
              {lockReasons.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setReason(r)}
                  className={cn(
                    'tap relative h-8 rounded-full border px-3 text-[13px] font-semibold',
                    reason === r ? 'border-clay bg-clay-soft text-clay' : 'border-line bg-card text-ink-2 hover:border-line-strong',
                  )}
                >
                  {r}
                </button>
              ))}
            </div>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="或填写其他原因" maxLength={100} className="mt-2" aria-label="锁定原因" />
          </Field>
        )}
        {tag?.locked && !UNLOCK_PERMISSIONS.some((p) => can(p)) && <Notice tone="info" title="解锁归前厅部负责人及以上" />}
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}
