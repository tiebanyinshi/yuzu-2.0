// 收银台「结账锁单」（8.3.27，店主 2026-12-03《发卡台与收银台优化 PRD》I04、D2；docs/CASHIER_V8326.md 第 6 节）：
//   · F9 打单并锁单：打这次要结的几张手牌的预打单，同时把它们的账单锁住（客人核对过，锁着期间不能挂账、转单、作废、打折、改票种）；
//     XD8（店主 2026-12-20）起「打单并锁单 / 仅打单 / 锁单」并成一条「打单」：F9 先问一句，回车照旧打单并锁账，也能选只打不锁、只锁不打；
//     「解锁」照旧单独一条；
//   · 解锁要写原因（D2）；8.3.31 后台打开「解开结账锁单要经理授权」以后，值班经理以下的先请经理当场授权；结账以后自动解开；
//   · 锁、解锁都带操作编号，没收到结果的照前台的「结果待确认」处理（页面上的 DeskPending）。

import { useState } from 'react';
import { Lock } from 'lucide-react';
import type { BillLock, VisitDetail } from '@shared/frontdesk';
import type { BillUnlockGrantRequest } from '@shared/grants';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { formatTime } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import { prebillUrl, reservePrintWindow } from '../frontdesk/hotkeys';
import { useBoard, useVisitsBatch } from '../frontdesk/queries';
import { useCan, useReasons } from '../../lib/session';
import { PRINT_CHOICES, type Ask, type Mate } from './cashierDeskModel';
import { askWhy } from './cashierDeskReason';
import { useVisitOp } from './visitOps';

/** 锁单这一套：两个带操作编号的操作 + 打单（F9）、解锁两条命令 */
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
  const lockOp = useVisitOp('bill_lock', visitId, o.staffName, '没锁成');
  const unlockOp = useVisitOp('bill_unlock', visitId, o.staffName, '没解锁成');
  const [grantFor, setGrantFor] = useState<{ mates: Mate[]; reason: string } | null>(null);
  const batch = useVisitsBatch(
    o.mates.map((m) => m.visitId),
    !!o.v && o.open,
    { focusId: o.v?.id ?? null, lazy: true },
  );
  /** 这张手牌锁着没有：焦点手牌看它自己的详情（定时取），别的看批量详情 */
  const lockOf = (id: number) => (id === o.v?.id ? o.v.billLock : batch.data?.find((d) => d.id === id)?.billLock) ?? null;
  const locked = (id: number) => !!lockOf(id);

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
      return toast({ tone: 'error', title: '这个账号不能锁单', body: print ? '要有结账权限；只打单请按 F9 选「只打不锁」' : '要有结账权限' });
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

  /** 只打不锁：打这几张的预打单（同 F9 打单并锁单打的那几张），账还能改 */
  const printOnly = (v: VisitDetail, mates: Mate[]) => {
    const win = reservePrintWindow();
    if (!win) return toast({ tone: 'error', title: '打印窗口被浏览器拦下了', body: '请在地址栏右侧允许本站弹出窗口，再按一次' });
    win.location.href = prebillUrl(
      v,
      mates.map((m) => m.visitId),
    );
  };

  /**
   * F9「打单」（XD8）：先问一句，回车是打单并锁账（同原来的 F9），也能选只打不锁、只锁不打。
   * 这几张都锁着了直接再打一张；这个账号不能锁账（要结账权限）的直接只打单。
   * 问完按回车、按数字或点选项都是按键当下，浏览器照样放行打印窗口
   */
  const printCmd = async (mates: Mate[]) => {
    const v = o.v;
    if (!mates.length || !v) return toast({ tone: 'info', title: '这次一张手牌都没勾' });
    if (mates.every((m) => locked(m.visitId))) return lock(mates, true);
    if (!o.canLock) {
      printOnly(v, mates);
      return toast({ tone: 'info', title: '只打了单，没锁账', body: '这个账号不能锁账（要有结账权限）' });
    }
    const how = await o.askFor({ title: '打单', prompt: `打 ${mates.map((m) => m.tagCode).join('、')} 的预打单给客人核对`, options: [...PRINT_CHOICES] });
    if (how === 'both' || how === 'lock') return lock(mates, how === 'both');
    if (how === 'print') printOnly(v, mates);
  };

  /** 解锁这几张里锁着的（要写原因） */
  const unlock = async (mates: Mate[]) => {
    // 团队先离场锁住的不送去解锁（服务端整批拒 TEAM_LEFT，连在店那张也解不开；收银台排查 2026-12-05）
    const left = mates.filter((m) => lockOf(m.visitId)?.teamLeft);
    const todo = mates.filter((m) => locked(m.visitId) && !lockOf(m.visitId)?.teamLeft);
    if (!todo.length)
      return toast(
        left.length
          ? { tone: 'info', title: `${left.map((m) => m.tagCode).join('、')} 的客人已经先离场`, body: '先离场（团员离场、代付离场）的账单不能单独解锁，最后一起结账时自动解开' }
          : { tone: 'info', title: '这几张手牌没有锁单' },
      );
    if (!o.canLock) return toast({ tone: 'error', title: '这个账号不能解锁', body: '要有结账权限' });
    const codes = todo.map((m) => m.tagCode);
    const r = await askWhy(o.askFor, toast, { title: '解锁', prompt: `解开 ${codes.join('、')} 的锁单，为什么？（会记进操作记录）`, placeholder: '解锁原因', picks: unlockReasons });
    if (!r) return;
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
    printCmd,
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
  // 团员先走以后（收银改版第一批）：一行写完——几点走的、牌收回了、账锁到团队最后一起结（原来折成两三行，把下面的明细挤掉）
  // 代付离场（店主 2026-12-16）的锁单原因以「代付离场」开头：账等付钱的那张结账时一起结
  const payBy = !!lock.reason?.startsWith('代付离场');
  if (lock.teamLeft)
    return (
      <span className="flex w-full min-w-0 items-center gap-2 rounded-sm bg-ember-soft px-2 py-1 text-[12.5px] font-semibold text-ember-deep" data-testid="bill-lock-strip" data-team-left="1">
        <Lock className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate" title={payBy ? '已代付离场：不能再改账，付钱的手牌结账时一起结、自动解开' : '团队成员已离场：不能再改账，团队最后一起结账时自动解开'}>
          {formatTime(lock.lockedAt)} {payBy ? '代付离场' : '已离场'} · 牌已收回 ·{' '}
          <span className="font-normal text-ink-3">{payBy ? '账锁着，付钱的手牌结账时一起结' : '账锁着，团队最后一起结账时解开'}</span>
        </span>
      </span>
    );
  return (
    <span className="flex w-full items-center gap-2 rounded-sm bg-ember-soft px-2 py-1 text-[12.5px] font-semibold text-ember-deep" data-testid="bill-lock-strip">
      <Lock className="size-3.5" />
      已锁单 · {lock.lockedByName} {formatTime(lock.lockedAt)} 锁{lock.reason ? ` · ${lock.reason}` : ''}
      <span className="font-normal text-ink-3">（客人核对过预打单，不能再挂账、转单、退项、打折）</span>
      {onUnlock && (
        <button type="button" className="ml-auto rounded-sm border border-ember px-1.5 text-[12px] hover:bg-paper" onClick={onUnlock} data-testid="bill-unlock">
          解锁
        </button>
      )}
    </span>
  );
}
