/**
 * 发卡台的 1 米以下儿童（店主 2026-12-17，docs/KIDS_REGISTRATION.md）：免票、不发手牌，只登记人数、分男童女童，
 * 记在带孩子的那位大人的牌上、跟着这张牌结账离店。
 *   · 输入区：平时只有一个小按钮「＋ 儿童」，点开（或 Tab 到）在按钮上方出人数框，填好按「好」收起，按钮变成「儿童 2 · 男童 1 · 女童 1」；
 *   · 接待单：写清儿童几位、记在哪张牌上；只填了儿童、没有大人时说明不能发；
 *   · 客人卡：这张牌上记了几位，点「改」补登后到的、改敲错的、孩子先走的（减少要选原因）。
 * 只管画：状态、提交都在 IssueDeskPage 里（客人卡的改由这里按「结果待确认」提交）。
 */
import { useEffect, useState } from 'react';
import { KID_DROP_REASON_LABELS, KID_DROP_REASONS, kidsCount, kidsLabel, MAX_KIDS_PER_VISIT, NO_KIDS, type KidDropReason, type VisitDetail, type VisitKids } from '@shared/frontdesk';
import { cn } from '../../lib/utils';
import { Button } from '../../components/ui';
import { PendingPanel, type useFrontdeskOp } from '../frontdesk/pending';
import { SEXES, type IssuePlan, type Sex } from './issueDeskModel';

const ROW_LABEL: Record<Sex, string> = { male: '男童', female: '女童' };
const rowCount = (k: VisitKids, row: Sex) => (row === 'male' ? k.boys : k.girls);

/** 一行 − 几位 +（按钮 44px，触屏好按）；active：键盘正在敲这一行 */
export function KidStepper({ row, n, onChange, active, disabled, testId }: { row: Sex; n: number; onChange: (n: number) => void; active?: boolean; disabled?: boolean; testId: string }) {
  const label = ROW_LABEL[row];
  return (
    <div
      className={cn('flex h-[52px] items-center justify-between gap-1 rounded-[12px] border bg-yuzu-tint pr-1 pl-2.5', active ? 'border-pine ring-2 ring-pine' : 'border-line-strong')}
      data-testid={testId}
      data-count={n}
    >
      <span className="mr-0.5 text-[14px] font-bold text-yuzu-deep">{label}</span>
      <span className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => onChange(n - 1)}
          disabled={disabled || n <= 0}
          aria-label={`${label}少一位`}
          data-testid={`${testId}-dec`}
          className="grid size-11 place-items-center rounded-[10px] border border-line bg-card text-[22px] font-bold text-ink disabled:text-ink-4"
        >
          −
        </button>
        <span className={cn('num min-w-7 text-center text-[24px] font-extrabold', n ? 'text-ink' : 'text-ink-4')}>{n}</span>
        <button
          type="button"
          onClick={() => onChange(n + 1)}
          disabled={disabled || n >= MAX_KIDS_PER_VISIT}
          aria-label={`${label}多一位`}
          data-testid={`${testId}-inc`}
          className="grid size-11 place-items-center rounded-[10px] border border-line bg-card text-[22px] font-bold text-ink disabled:text-ink-4"
        >
          +
        </button>
      </span>
    </div>
  );
}

export interface KidInput {
  kids: VisitKids;
  /** 人数框里键盘正在敲的那一行 */
  row: Sex;
  open: boolean;
  pick: (row?: Sex) => void;
  close: () => void;
  set: (row: Sex, n: number) => void;
}

/** 输入区里的「＋ 儿童」：平时一个小按钮，点开在上方出人数框 */
export function KidsPill({ kid }: { kid: KidInput }) {
  const n = kidsCount(kid.kids);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => (kid.open ? kid.close() : kid.pick())}
        aria-expanded={kid.open}
        data-testid="kids-toggle"
        data-count={n}
        title="1 米以下儿童：免票、不发手牌，只登记人数"
        className={cn(
          'h-11 rounded-full border px-3.5 text-[13.5px] font-bold',
          n ? 'border-yuzu bg-yuzu-soft text-yuzu-deep' : 'border-dashed border-line-strong bg-card text-ink-2 hover:border-ink-3',
          kid.open && 'ring-2 ring-pine',
        )}
      >
        {n ? `儿童 ${n} · ${kidsLabel(kid.kids)}` : '＋ 儿童'}
      </button>
      {kid.open && (
        <div
          role="group"
          aria-label="1 米以下儿童"
          data-testid="kids-pop"
          className="absolute bottom-[calc(100%+8px)] left-0 z-20 w-[316px] rounded-[14px] border border-line-strong bg-card p-3 shadow-pop"
        >
          <div className="flex items-baseline gap-2">
            <b className="text-[14px]">1 米以下儿童</b>
            <span className="text-[12.5px] text-ink-3">不发牌 · 不收费</span>
          </div>
          <div className="mt-2.5 flex flex-col gap-2">
            {SEXES.map((row) => (
              <KidStepper key={row} row={row} n={rowCount(kid.kids, row)} onChange={(x) => kid.set(row, x)} active={kid.row === row} testId={`kids-${row}`} />
            ))}
          </div>
          <p className="mt-2 text-[12px] text-ink-3">敲数字改正在亮的那一行，Tab 换下一行，回车收起</p>
          <div className="mt-2 flex justify-end gap-2">
            <Button
              size="md"
              onClick={() => {
                kid.set('male', 0);
                kid.set('female', 0);
              }}
              data-testid="kids-zero"
            >
              清零
            </Button>
            <Button variant="primary" size="md" onClick={kid.close} kbd="Enter" data-testid="kids-done">
              好
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** 接待单里那一块：儿童几位、记在哪张牌上；只填了儿童时说明不能发 */
export function KidsOrderBlock({ kids, hosts, plan }: { kids: VisitKids; hosts: Record<string, VisitKids>; plan: IssuePlan }) {
  const n = kidsCount(kids);
  if (!n) return null;
  const rows = Object.entries(hosts).flatMap(([code, k]) => {
    const male = plan.male.codes.includes(code);
    return [
      k.boys ? `男童 ${k.boys} 位 → 记在 ${code}${male ? '（第一张男宾牌）' : '（这一单没有男宾，记在第一张牌）'}` : '',
      k.girls ? `女童 ${k.girls} 位 → 记在 ${code}${!male ? '（第一张女宾牌）' : '（这一单没有女宾，记在第一张牌）'}` : '',
    ].filter(Boolean);
  });
  return (
    <div className="mt-2.5 rounded-[10px] border border-yuzu-soft bg-yuzu-tint px-2.5 py-2" data-testid="order-kids">
      <p className="text-[13px] font-extrabold text-yuzu-deep">儿童 {n} 位 · 不发牌 · 不收费</p>
      {rows.length ? (
        rows.map((r) => (
          <p key={r} className="num mt-0.5 text-[13px] text-ink-2">
            {r}
          </p>
        ))
      ) : (
        <p className="mt-0.5 text-[13px] font-bold text-clay" data-testid="order-kids-blocked">
          儿童要跟大人一起登记：先填大人人数
        </p>
      )}
    </div>
  );
}

/**
 * 客人卡上的「1 米以下儿童」：收着时一行（几位 + 改），点开改人数、有减少时选原因、保存。
 * 提交走「结果待确认」（业务类型 visit_kids）：页面带上改之前看到的人数，别的终端刚改过时服务端拒绝
 */
export function GuestKids({ cv, kidsOp, after }: { cv: VisitDetail; kidsOp: ReturnType<typeof useFrontdeskOp<VisitDetail>>; after: (x: { id: number }, title: string, body?: string) => void }) {
  const was = cv.kids ?? NO_KIDS;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<VisitKids>(was);
  const [reason, setReason] = useState<KidDropReason | null>(null);
  // 换了一位客人、或者这一位的人数刚被改过：草稿跟着回到现在的人数
  const { boys: wasBoys, girls: wasGirls } = was;
  useEffect(() => {
    setOpen(false);
    setDraft({ boys: wasBoys, girls: wasGirls });
    setReason(null);
  }, [cv.id, wasBoys, wasGirls]);
  const drop = draft.boys < was.boys || draft.girls < was.girls;
  const changed = draft.boys !== was.boys || draft.girls !== was.girls;
  const closed = cv.status !== 'open';
  // 请求在路上、或者有一笔待确认：草稿的人数、原因、收起与保存一起锁住，回来以后照服务端的人数重置
  const locked = kidsOp.locked;
  const save = async () => {
    if (locked) return;
    if (!changed) return setOpen(false);
    if (drop && !reason) return;
    const done = await kidsOp.submit((key) => ({
      url: `/api/frontdesk/visits/${cv.id}/kids`,
      body: { clientKey: key, boys: draft.boys, girls: draft.girls, expectBoys: was.boys, expectGirls: was.girls, reason: drop ? reason : null },
      tagCodes: [cv.tag.code],
      summary: `手牌 ${cv.tag.code} 的 1 米以下儿童：${kidsLabel(was) || '没有'} → ${kidsLabel(draft) || '没有'}${drop && reason ? `（${KID_DROP_REASON_LABELS[reason]}）` : ''}`,
      amount: null,
    }));
    if (done) after(done, `手牌 ${cv.tag.code} 的儿童改好了`, kidsLabel(done.kids) ? `现在记着${kidsLabel(done.kids)}` : '现在没有记儿童');
  };
  return (
    <div className="mt-2" data-testid="card-kids">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-bold">1 米以下儿童</span>
        <span className="num text-[13px] text-ink-2" data-testid="card-kids-now">
          {kidsLabel(was) || '没有'}
        </span>
        {!closed && (
          <button
            type="button"
            onClick={() => setOpen((x) => !x)}
            disabled={locked}
            aria-expanded={open}
            data-testid="card-kids-toggle"
            className="h-9 rounded-full border border-line-strong bg-card px-3 text-[13px] font-semibold text-ink hover:border-ink-3 disabled:opacity-50"
          >
            {open ? '收起' : kidsCount(was) ? '改' : '＋ 儿童'}
          </button>
        )}
      </div>
      {open && (
        <div className="mt-2 rounded-[12px] border border-yuzu-soft bg-yuzu-tint p-2.5" data-testid="card-kids-edit">
          <div className="flex flex-wrap gap-2">
            {SEXES.map((row) => (
              <KidStepper
                key={row}
                row={row}
                n={rowCount(draft, row)}
                onChange={(x) => setDraft((d) => ({ ...d, [row === 'male' ? 'boys' : 'girls']: Math.max(0, Math.min(MAX_KIDS_PER_VISIT, x)) }))}
                disabled={locked}
                testId={`card-kids-${row}`}
              />
            ))}
          </div>
          {drop && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5" data-testid="card-kids-reasons">
              <span className="text-[13px] font-semibold text-clay">人数减少，选个原因：</span>
              {KID_DROP_REASONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setReason(r)}
                  disabled={locked}
                  aria-pressed={reason === r}
                  data-testid={`card-kids-reason-${r}`}
                  className={cn(
                    'h-10 rounded-full border px-3.5 text-[13px] font-semibold disabled:opacity-50',
                    reason === r ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-card text-ink',
                  )}
                >
                  {KID_DROP_REASON_LABELS[r]}
                </button>
              ))}
            </div>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button variant="primary" size="md" onClick={() => void save()} disabled={locked || !changed || (drop && !reason)} data-testid="card-kids-save">
              {kidsOp.busy ? '正在保存…' : '保存'}
            </Button>
            <span className="min-w-40 flex-1 text-[12.5px] text-ink-3">
              {changed ? `原来 ${kidsLabel(was) || '没有'} → 改成 ${kidsLabel(draft) || '没有'}` : '后到的孩子在这里补登；敲错了、孩子先走了也在这里改'}
            </span>
          </div>
        </div>
      )}
      <PendingPanel op={kidsOp} onResolved={(x) => after(x, `手牌 ${x.tag.code} 的儿童改好了`)} />
    </div>
  );
}
