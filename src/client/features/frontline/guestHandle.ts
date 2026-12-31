/** 发卡台「客人待处理」点「已处理」（店主 2026-12-27，docs/GUEST_PENDING.md）：问一句怎么处理的，带操作编号提交，这位客人各页的红标一起消 */
import { overstayOf } from '@shared/frontdesk-risk';
import type { GuestRules } from '@shared/frontdesk-v8223';
import { seenOf, type PendingGuest } from '@shared/guest-pending';
import { formatYuan } from '@shared/money';
import type { useToast } from '../../components/Toast';
import { stayMinutes } from '../frontdesk/queries';
import type { useAsk } from './deskKit';
import type { useVisitOp } from './visitOps';

interface HandleCtx {
  op: ReturnType<typeof useVisitOp>;
  askFor: ReturnType<typeof useAsk>['askFor'];
  toast: ReturnType<typeof useToast>;
  now: number;
  rules: Pick<GuestRules, 'risk'>;
  refresh: (visitIds: number[]) => void;
}

/** 处理以后什么时候还会再提醒；上报、未结离店处理了就没有了 */
function nextText(g: PendingGuest, now: number, rules: Pick<GuestRules, 'risk'>): string {
  if (g.leftAt) return '';
  const over = overstayOf(stayMinutes(g.checkedInAt, now));
  const again = [over && `在店满 ${over.hours + 24} 小时`, g.reasons.some((r) => r.kind === 'amount') && `挂账再多 ${formatYuan(rules.risk.amountCents)}`].filter(Boolean);
  return again.length ? `${again.join('、或')}再提醒；` : '';
}

export async function handlePendingGuest(g: PendingGuest, { op, askFor, toast, now, rules, refresh }: HandleCtx) {
  const kinds = g.reasons.map((r) => r.kind);
  const quick = kinds.includes('unsettled')
    ? ['联系上了，约好回来结', '同行的人答应代付']
    : kinds.includes('report')
      ? ['到场处理好了', '交给对应部门了']
      : ['人还在店，已提醒结账', '人还在店，客人要继续待'];
  const note = (
    await askFor({
      title: `${g.tagCode} 已处理`,
      prompt: `${g.reasons.map((r) => r.text).join('；')}。怎么处理的？`,
      options: quick.map((x) => ({ label: x, value: x })),
      placeholder: '也可以直接敲一句',
      tooShort: '至少写 2 个字',
    })
  )?.trim();
  if (!note) return;
  if (note.length < 2) return void toast({ tone: 'error', title: '至少写 2 个字' });
  const done = await op.submit((key) => ({
    url: `/api/frontdesk/visits/${g.visitId}/handled`,
    body: { clientKey: key, note, seen: seenOf(g.reasons) },
    tagCodes: [g.tagCode],
    visitIds: [g.visitId],
    summary: `已处理（${note}）`,
    amount: null,
  }));
  // 没记上的也重取：别人刚处理过、刚多了一条，清单要跟上
  refresh([g.visitId]);
  if (done) toast({ tone: 'success', title: `${g.tagCode} 已处理`, body: `${nextText(g, now, rules)}各页的红标一起消，记录在「已处理」里，也进今天的日报` });
}
