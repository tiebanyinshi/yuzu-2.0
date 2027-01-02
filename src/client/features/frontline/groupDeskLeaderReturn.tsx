/**
 * 发卡台「团队」页签：负责人又回来了（收银台改版 CX25，店主 2026-12-07；docs/CASHIER_REVAMP.md 第 12 节）。
 * 负责人（主手牌）办过先离场（CX23，人走了不能回来）以后又来了：在原预订下按普通客人另发一张牌——走接待发牌（类型 checkin，
 * 「结果待确认」与散客发牌同一套），多带 leaderReturnBookingId。这张牌不进团、不是主手牌、不能挂主，自己的消费自己结。
 * 只在负责人办过先离场的团里出现。
 */
import { useState } from 'react';
import { normalizeTagCode, TAG_CODE_PATTERN, type CheckinResult } from '@shared/frontdesk';
import type { GroupBookingDetail } from '@shared/group-reception';
import { useToast } from '../../components/Toast';
import { Button, Input } from '../../components/ui';
import type { useFrontdeskOp } from '../frontdesk/pending';
import { useBoard } from '../frontdesk/queries';

export function LeaderReturn({ booking: b, op, onDone }: { booking: GroupBookingDetail; op: ReturnType<typeof useFrontdeskOp<CheckinResult>>; onDone: () => void }) {
  const toast = useToast();
  const board = useBoard();
  const [input, setInput] = useState('');
  const left = b.visits.find((v) => v.master && v.leftEarly);
  if (!left || b.status === 'cancelled') return null;
  const issue = async () => {
    if (op.locked) return; // 连按两下回车只发一笔（内测复盘，2027-01-01）
    const code = normalizeTagCode(input);
    if (!TAG_CODE_PATTERN.test(code)) return toast({ tone: 'error', title: '牌号格式不对', body: '例如 A023、1088' });
    const zone = board.data?.tags.find((t) => t.code === code)?.zone;
    if (!zone) return toast({ tone: 'error', title: board.data ? `没有牌号 ${code}` : '手牌清单还没取回来，稍等再试' });
    const done = await op.submit((key) => ({
      url: '/api/frontdesk/checkins',
      body: { clientKey: key, joinVisitId: null, leaderReturnBookingId: b.id, guests: [{ tagCode: code, zone }] },
      tagCodes: [code],
      summary: `团队「${b.teamName}」负责人回来了，在原预订下另发普通牌 ${code}`,
      amount: null,
    }));
    if (!done) return;
    setInput('');
    onDone();
    toast({ tone: 'success', title: `已另发普通牌 ${code}`, body: `记在原预订 ${b.bookingNo} 下；不是主手牌、不能挂主，自己的消费自己结` });
  };
  return (
    <section className="grid gap-2" aria-label="负责人回来了" data-testid="group-leader-return">
      <h3 className="text-[14px] font-bold">负责人回来了</h3>
      <p className="text-[12.5px] text-ink-3">负责人（原主手牌 {left.tagCode}）已先离场，人走了不能回来：回来的按普通客人另发一张牌，记在这张预订下；不是主手牌、不能挂主。</p>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && input.trim()) {
              e.preventDefault();
              void issue();
            }
          }}
          placeholder="新的手牌号"
          disabled={!!op.pending}
          fullWidth={false}
          className="w-[200px]"
          data-testid="group-leader-return-input"
        />
        <Button disabled={!input.trim() || !!op.pending} loading={op.state.phase === 'busy'} onClick={() => void issue()} data-testid="group-leader-return-issue">
          另发普通牌
        </Button>
      </div>
    </section>
  );
}
