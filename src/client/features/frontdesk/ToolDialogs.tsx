// 前台小工具（v0.5.0）：按牌号（1205-19）、姓名、称呼或手机尾号找在店客人；前台账务自检（8.3.23 从旧版发卡台搬来，两个台都用）。
// 锁牌 / 解锁在 TagLockDialog.tsx（按需加载）。

import { useMemo, useState } from 'react';
import { matchTags, type BoardTag } from '@shared/frontdesk';
import { cn, formatTime } from '../../lib/utils';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { Input, Notice, Skeleton } from '../../components/ui';
import { ZoneChip } from './parts';
import { useFrontdeskChecks } from './queries';

/**
 * 找在店客人：牌号（1205-19，店主 2026-12-05：敲牌号、敲末几位都找得到，滴卡由页面直接打开那位）排在前面；
 * 姓名、称呼按包含匹配；1–4 位数字也按会员手机尾号匹配
 */
export function FindGuestDialog({ open, tags, onClose, onPick }: { open: boolean; tags: BoardTag[]; onClose: () => void; onPick: (visitId: number) => void }) {
  const [q, setQ] = useState('');
  useResetOnOpen(open, () => setQ(''));
  const query = q.trim();
  const results = useMemo(() => {
    if (!query) return [];
    const digits = /^\d{1,4}$/.test(query);
    const inStore = tags.filter((t) => t.visit);
    const byCode = /^[A-Za-z0-9]+$/.test(query) ? matchTags(inStore, query) : [];
    const rest = inStore.filter((t) => {
      if (byCode.includes(t)) return false;
      const v = t.visit!;
      if (digits) return !!v.memberPhoneTail?.endsWith(query);
      return (v.memberName ?? '').includes(query) || v.guestLabel.includes(query);
    });
    return [...byCode, ...rest];
  }, [tags, query]);
  const pick = (t: BoardTag) => {
    onPick(t.visit!.id);
    onClose();
  };

  return (
    <Dialog open={open} onClose={onClose} title="找在店客人" description="敲牌号（末几位也行）、会员姓名、散客称呼或手机尾号（后 4 位）；滴卡直接打开那位客人">
      <Input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          // 只对上一位、或牌号完全一样的那一位：回车直接打开
          const exact = results.find((t) => t.code === query.toUpperCase());
          if (e.key === 'Enter' && (exact || results.length === 1)) pick(exact ?? results[0]!);
        }}
        placeholder="牌号、姓名、称呼或手机尾号"
        aria-label="牌号、姓名、称呼或手机尾号"
        data-autofocus
        data-testid="find-guest-input"
        autoComplete="off"
      />
      {query && (
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line" data-testid="find-guest-results">
          {results.length === 0 ? (
            <li className="px-4 py-3 text-[13px] text-ink-3">没有找到在店的「{query}」</li>
          ) : (
            results.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => pick(t)}
                  className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-left hover:bg-paper-2/60"
                  data-testid={`find-guest-${t.code}`}
                >
                  <span className="num text-[16px] font-bold">{t.code}</span>
                  <ZoneChip zone={t.zone} />
                  <span className="font-semibold">{t.visit!.memberName ?? (t.visit!.guestLabel || '散客')}</span>
                  {t.visit!.memberPhoneTail && <span className="num text-[12.5px] text-ink-3">尾号 {t.visit!.memberPhoneTail}</span>}
                  <span className="flex-1" />
                  <span className="num text-[12.5px] text-ink-3">{formatTime(t.visit!.checkedInAt)} 入场</span>
                  <Money cents={t.visit!.amountCents} className="font-bold" />
                </button>
              </li>
            ))
          )}
        </ul>
      )}
      {results.length > 1 && <p className="mt-2 text-[12.5px] text-ink-3">对上 {results.length} 位，请点选</p>}
    </Dialog>
  );
}

/** 前台账务自检：手牌、来访、账单与明细之间的一致性（只读） */
export function ChecksDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const checks = useFrontdeskChecks(open);
  return (
    <Dialog open={open} onClose={onClose} title="前台账务自检" description="手牌、来访、账单与明细之间的一致性；会员钱包与日结另有自检">
      {checks.isPending ? (
        <Skeleton className="h-32" />
      ) : checks.error ? (
        <Notice tone="error" title={checks.error.message} />
      ) : (
        <ul className="space-y-2.5">
          {checks.data.map((c) => (
            <li key={c.key} className={cn('rounded-lg border px-4 py-3', c.ok ? 'border-pine/20 bg-pine-tint' : 'border-clay/30 bg-clay-soft/50')}>
              <p className={cn('text-[14px] font-bold', c.ok ? 'text-pine' : 'text-clay')}>
                {c.ok ? '✓ 通过' : '✗ 异常'} · {c.label}
              </p>
              <p className="mt-0.5 text-[12.5px] text-ink-2">{c.detail}</p>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
