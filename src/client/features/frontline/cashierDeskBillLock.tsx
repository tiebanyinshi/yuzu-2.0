// 收银台「结账锁单」（8.3.27，店主 2026-12-03《发卡台与收银台优化 PRD》I04、D2；docs/CASHIER_V8326.md 第 6 节）：
//   · F9 打单并锁单：打这次要结的几张手牌的预打单，同时把它们的账单锁住（客人核对过，锁着期间不能挂账、转单、作废、打折、改票种）；
//     「仅打单」只打不锁；「锁单」「解锁」两条命令单独做；
//   · 解锁要写原因（D2）；8.3.31 后台打开「解开结账锁单要经理授权」以后，值班经理以下的先请经理当场授权；结账以后自动解开；
//   · 锁、解锁都带操作编号，没收到结果的照前台的「结果待确认」处理（页面上的 DeskPending）。

import { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import type { BillLock, FrontdeskOpLookup, VisitDetail } from '@shared/frontdesk';
import type { BillUnlockGrantRequest } from '@shared/grants';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { formatTime } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import { prebillUrl, reservePrintWindow } from '../frontdesk/hotkeys';
import { useFrontdeskOp } from '../frontdesk/pending';
import { useBoard, useVisitsBatch } from '../frontdesk/queries';
import { useCan, useReasons } from '../../lib/session';
import type { Ask, Mate } from './cashierDeskModel';

/** 锁单这一套：两个带操作编号的操作 + 打单并锁单、解锁两条命令 */
export function useBillLock(o: {
  v: VisitDetail | null;
  open: boolean;
  /** 这一组在店的手牌（同中栏的连续账单流，批量详情共用一份缓存） */
  mates: Mate[];
  staffName: string;
  askFor: (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
  refreshTeam: (ids: number[]) => void;
  canLock: boolean;
}) {
  // 解锁的快选原因在后台「快捷原因」里设（收银台抢救 2026-12-05），也可以直接敲
  const unlockReasons = useReasons('billUnlockReasons');
  const toast = useToast();
  const can = useCan();
  /** 解锁要当场授权（8.3.31 D2：后台开关打开、本人不是值班经理以上） */
  const unlockAuth = !!useBoard().data?.rules.billUnlockRequireAuth && !can('auth.discount');
  const visitId = o.v?.id ?? null;
  const pick = (found: Extract<FrontdeskOpLookup, { found: true }>) => ('visit' in found ? found.visit : null);
  const lockOp = useFrontdeskOp<VisitDetail>({ type: 'bill_lock', visitId, staffName: o.staffName, pick });
  const unlockOp = useFrontdeskOp<VisitDetail>({ type: 'bill_unlock', visitId, staffName: o.staffName, pick });
  const [grantFor, setGrantFor] = useState<{ mates: Mate[]; reason: string } | null>(null);
  const batch = useVisitsBatch(
    o.mates.map((m) => m.visitId),
    !!o.v && o.open,
  );
  /** 这张手牌锁着没有：焦点手牌看它自己的详情（定时取），别的看批量详情 */
  const lockOf = (id: number) => (id === o.v?.id ? o.v.billLock : batch.data?.find((d) => d.id === id)?.billLock) ?? null;
  const locked = (id: number) => !!lockOf(id);
  useEffect(() => {
    if (lockOp.state.phase === 'error') toast({ tone: 'error', title: '没锁成', body: lockOp.state.message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lockOp.state]);
  useEffect(() => {
    if (unlockOp.state.phase === 'error') toast({ tone: 'error', title: '没解锁成', body: unlockOp.state.message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unlockOp.state]);

  /**
   * 锁这几张（已经锁着的跳过）；print = 同时打这几张的预打单（F9 打单并锁单）：
   * 按键当下先占一个空白打印窗口，锁单成功后才让它读账单、打印；没锁成（被拒、结果待确认）的关掉不打，免得客人拿到一张没锁住的单
   */
  const lock = async (mates: Mate[], print: boolean) => {
    const ids = mates.map((m) => m.visitId);
    const v = o.v;
    if (!ids.length || !v) return toast({ tone: 'info', title: '这次一张手牌都没勾' });
    const win = print ? reservePrintWindow() : null;
    if (print && !win) return toast({ tone: 'error', title: '打印窗口被浏览器拦下了，没锁单', body: '请在地址栏右侧允许本站弹出窗口，再按一次' });
    const printNow = () => {
      if (win) win.location.href = prebillUrl(v, ids);
    };
    const todo = mates.filter((m) => !locked(m.visitId));
    if (!todo.length) {
      printNow();
      return print ? undefined : toast({ tone: 'info', title: '这几张手牌已经锁着了' });
    }
    if (!o.canLock) {
      win?.close();
      return toast({ tone: 'error', title: '这个账号不能锁单', body: print ? '要有结账权限；只打单请用「仅打单」' : '要有结账权限' });
    }
    const codes = todo.map((m) => m.tagCode);
    const done = await lockOp.submit((key) => ({
      url: '/api/frontdesk/visits/bill-lock',
      body: { clientKey: key, visitIds: todo.map((m) => m.visitId) },
      tagCodes: codes,
      visitIds: todo.map((m) => m.visitId),
      summary: `结账锁单 ${codes.join('、')}`,
      amount: null,
    }));
    if (!done) {
      win?.close();
      return;
    }
    printNow();
    o.refreshTeam(ids);
    toast({ tone: 'success', title: `已锁单 ${codes.join('、')}`, body: '锁着期间不能再挂账、转单、退项、打折；要改先解锁' });
  };

  /** 解锁这几张里锁着的（要写原因） */
  const unlock = async (mates: Mate[]) => {
    // 团队先离场锁住的不送去解锁（服务端整批拒 TEAM_LEFT，连在店那张也解不开；收银台排查 2026-12-05）
    const left = mates.filter((m) => lockOf(m.visitId)?.teamLeft);
    const todo = mates.filter((m) => locked(m.visitId) && !lockOf(m.visitId)?.teamLeft);
    if (!todo.length)
      return toast(
        left.length
          ? { tone: 'info', title: `${left.map((m) => m.tagCode).join('、')} 的客人已经离场（团队）`, body: '先离场的账单不能单独解锁，最后一起结账时自动解开' }
          : { tone: 'info', title: '这几张手牌没有锁单' },
      );
    if (!o.canLock) return toast({ tone: 'error', title: '这个账号不能解锁', body: '要有结账权限' });
    const codes = todo.map((m) => m.tagCode);
    const reason = await o.askFor({
      title: '解锁',
      prompt: `解开 ${codes.join('、')} 的锁单，为什么？（会记进操作记录）`,
      placeholder: '解锁原因',
      options: unlockReasons.map((r) => ({ label: r, value: r })),
    });
    const r = reason?.trim() ?? '';
    if (!r) return;
    if (r.length < 2) return toast({ tone: 'error', title: '原因写清楚一点', body: '至少 2 个字' });
    if (unlockAuth) return setGrantFor({ mates: todo, reason: r.slice(0, 60) });
    await submitUnlock(todo, r.slice(0, 60), null);
  };
  const submitUnlock = async (todo: Mate[], r: string, grantId: string | null) => {
    setGrantFor(null);
    const codes = todo.map((m) => m.tagCode);
    const done = await unlockOp.submit((key) => ({
      url: '/api/frontdesk/visits/bill-unlock',
      body: { clientKey: key, visitIds: todo.map((m) => m.visitId), reason: r, ...(grantId ? { grantId } : {}) },
      tagCodes: codes,
      visitIds: todo.map((m) => m.visitId),
      summary: `结账解锁 ${codes.join('、')}（${r}）`,
      amount: null,
    }));
    if (done) {
      o.refreshTeam(todo.map((m) => m.visitId));
      toast({ tone: 'success', title: `已解锁 ${codes.join('、')}` });
    }
  };
  const ids = grantFor ? grantFor.mates.map((m) => m.visitId).sort((a, b) => a - b) : [];
  const dialog = grantFor && (
    <AuthorizeDialog<BillUnlockGrantRequest>
      open
      request={{ purpose: 'bill_unlock', scope: { visitIds: ids, reason: grantFor.reason } }}
      lines={[`解开 ${grantFor.mates.map((m) => m.tagCode).join('、')} 的锁单`, `原因：${grantFor.reason}`]}
      onClose={() => setGrantFor(null)}
      onGranted={(g) => void submitUnlock(grantFor.mates, grantFor.reason, g.grantId)}
    />
  );
  return {
    locked,
    lock,
    unlock,
    dialog,
    pending: [
      { name: '锁单', op: lockOp },
      { name: '结账解锁', op: unlockOp },
    ],
  };
}

/** 中栏抬头的锁单条：谁、几点锁的，原因，「解锁」 */
export function BillLockStrip({ lock, onUnlock }: { lock: BillLock; onUnlock?: () => void }) {
  return (
    <span className="flex w-full items-center gap-2 rounded-sm bg-ember-soft px-2 py-1 text-[12.5px] font-semibold text-ember" data-testid="bill-lock-strip">
      <Lock className="size-3.5" />
      已锁单 · {lock.lockedByName} {formatTime(lock.lockedAt)} 锁{lock.reason ? ` · ${lock.reason}` : ''}
      <span className="font-normal text-ink-3">{lock.teamLeft ? '（团队成员已离场：不能再改账，最后一起结账时自动解开）' : '（客人核对过预打单，不能再挂账、转单、退项、打折）'}</span>
      {onUnlock && !lock.teamLeft && (
        <button type="button" className="ml-auto rounded-sm border border-ember px-1.5 text-[12px] hover:bg-paper" onClick={onUnlock} data-testid="bill-unlock">
          解锁
        </button>
      )}
    </span>
  );
}
