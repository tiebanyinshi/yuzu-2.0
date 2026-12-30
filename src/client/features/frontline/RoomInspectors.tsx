/**
 * 清房员、查房员（店主 2026-12-14，docs/CRM_ROOM_FLOW.md 第 49、50 节）：主管从当天在班的康美部员工里点几位当今天的清房员 / 查房员，
 * 待清的技师房、床位只派给清房员，待查的只派给查房员（两套一样的逻辑）——选中那间输 qs 手动指派只在那一套里选，「一键分配」按床位均匀分。
 * 这里是房态页「待清」「待查」两个分类下的「派清房 / 派查房」打开的窗口（不在房态页上常驻占一行，点入口弹窗看）：
 * 最上面是还没派人的待清 / 待查房和「一键分配」，下面列本店康美部的员工、在不在班、今天清完 / 查完几间（几床）、手上几间，勾上的就是今天的这一套。
 * 每次保存带一个操作编号（R14 结果待确认）：发之前把编号与原请求存进本机浏览器并读回核对，存不下就不发；
 * 没收到回应（断网、超时、服务器出错）的留着，勾选锁住、按钮变「再试一次」原样重提同一个编号——关掉窗口、刷新页面回来照样在；
 * 服务端同编号只返回、不再改，所以不会把别人后来改的名单改回去。成功或明确被拒绝才删；别的营业日留下的不再提交，直接删。
 * 本机存储谁都能改（R15）：读回来的只认封闭格式（编号是 UUID、营业日、员工编号去重且不超过 30 个、没有别的字段），
 * 还得是本人（当前登录的员工）在本店存的才列、才重提；地址固定、请求按这几个字段重新拼，不照存着的原样发。
 */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CLEAN_DUTY_STAFF, inspectorLoadText, MAX_INSPECTORS, type CleanDuty, type InspectorBoard } from '@shared/room-center-1211';
import { api, isRejected } from '../../lib/api';
import { PENDING_NOT_SENT } from '../../lib/pendingStorage';
import { useSession } from '../../lib/session';
import { cn, uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Notice } from '../../components/ui';

const KEY = ['room-inspectors'] as const;
const PATH = '/api/room-center/inspectors';
const fetchBoard = (duty: CleanDuty) => api.get<InspectorBoard>(`${PATH}?duty=${duty}`);
/** 这一套管的房（待清 / 待查）与做的事（清 / 查） */
export const DUTY_WORDS: Record<CleanDuty, { status: string; verb: string }> = { clean: { status: '待清', verb: '清' }, inspect: { status: '待查', verb: '查' } };

/** 结果待确认的那一次保存：谁、哪家店、哪个营业日、操作编号、原请求 */
interface InspectorsPending {
  clientKey: string;
  staffId: number;
  storeId: number;
  date: string;
  staffIds: number[];
  seen: number[];
}
const PENDING_FIELDS = ['clientKey', 'date', 'seen', 'staffId', 'staffIds', 'storeId'].join();
/** 两套各记各的（查房员沿用 684 以来的键：升级前留下的那一次照样认得） */
const PENDING_KEY: Record<CleanDuty, string> = { inspect: 'yuzu.roomInspectors.pending.v1', clean: 'yuzu.roomCleaners.pending.v1' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const posId = (x: unknown) => Number.isSafeInteger(x) && (x as number) > 0;
const ids = (v: unknown) => Array.isArray(v) && v.length <= MAX_INSPECTORS && v.every(posId) && new Set(v).size === v.length;

/** 本机记着的那一次：格式不对、不是本人在本店存的，一律不认（不列、不发） */
function readPending(duty: CleanDuty, staffId: number, storeId: number): InspectorsPending | null {
  try {
    const v = JSON.parse(localStorage.getItem(PENDING_KEY[duty]) ?? 'null') as Record<string, unknown> | null;
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join() !== PENDING_FIELDS) return null;
    const ok =
      typeof v.clientKey === 'string' &&
      UUID.test(v.clientKey) &&
      typeof v.date === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(v.date) &&
      v.staffId === staffId &&
      v.storeId === storeId &&
      ids(v.staffIds) &&
      ids(v.seen);
    return ok ? (v as unknown as InspectorsPending) : null;
  } catch {
    return null;
  }
}

/** 存进本机并读回核对；存不下返回 false */
function writePending(duty: CleanDuty, p: InspectorsPending | null): boolean {
  const raw = p ? JSON.stringify(p) : null;
  const key = PENDING_KEY[duty];
  try {
    if (raw === null) localStorage.removeItem(key);
    else localStorage.setItem(key, raw);
    return localStorage.getItem(key) === raw;
  } catch {
    return false;
  }
}

const UNSURE = '没连上，不知道设没设好：点「再试一次」按那次的勾选原样核对一次（设过的不会重复设，也不会盖掉别人后来的改动）';

/** 设清房员 / 查房员、指派、一键分配以后：各处的名单都重新取（两套一起） */
export function useRefreshInspectors() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: KEY });
}

/** 一键分配的结果，写在窗口里 */
export interface AutoOutcome {
  ok: boolean;
  title: string;
  detail?: string;
}

export function InspectorsDialog({
  duty,
  waiting,
  autoBusy,
  onAuto,
  onClose,
  onSaved,
}: {
  /** 哪一套：clean 清房员（待清的房）/ inspect 查房员（待查的房） */
  duty: CleanDuty;
  /** 还没派人的待清 / 待查房（房号） */
  waiting: string[];
  autoBusy: boolean;
  onAuto: () => Promise<AutoOutcome | null>;
  onClose: () => void;
  onSaved: (b: InspectorBoard) => void;
}) {
  const q = useQuery({ queryKey: [...KEY, duty, 'dialog'], queryFn: () => fetchBoard(duty), refetchOnMount: 'always' });
  const who = CLEAN_DUTY_STAFF[duty];
  const words = DUTY_WORDS[duty];
  const session = useSession();
  const me = session.staff.id;
  const storeId = session.store.id;
  const refresh = useRefreshInspectors();
  const [picked, setPicked] = useState<Set<number> | null>(null);
  const [busy, setBusy] = useState(false);
  // 结果不确定的那一次提交（本机记着的）：原样留着，再点就用同一个操作编号重提
  const [pending, setPending] = useState<InspectorsPending | null>(() => readPending(duty, me, storeId));
  const [problem, setProblem] = useState<string | null>(() => (pending ? UNSURE : null));
  const [autoNote, setAutoNote] = useState<AutoOutcome | null>(null);
  const b = q.data;
  const stale = !!(b && pending && pending.date !== b.date);
  useEffect(() => {
    // 别的营业日留下的：那天的名单已经不用了，不再提交
    if (!stale) return;
    writePending(duty, null);
    setPending(null);
    setProblem(null);
  }, [stale, duty]);
  const seen = b ? b.staff.filter((s) => s.inspector).map((s) => s.id) : [];
  const on = pending ? new Set(pending.staffIds) : (picked ?? new Set(seen));
  const toggle = (id: number, yes: boolean) => setPicked(new Set([...on].filter((x) => x !== id).concat(yes ? [id] : [])));
  const changed = on.size !== seen.length || seen.some((id) => !on.has(id));
  // 一键分配按库里存着的名单分：勾了没保存的、结果待确认的先保存
  const autoBlock = !b ? `正在取${who}…` : pending ? '上次保存还没确认：先点「再试一次」' : changed ? `勾选改了还没保存：先保存${who}` : !seen.length ? `今天还没设${who}：先在下面勾上、保存` : null;
  const auto = async () => {
    setAutoNote(null);
    setAutoNote(await onAuto());
  };
  const save = async () => {
    if (!b || busy || stale) return;
    const req = pending ?? { clientKey: uuid(), staffId: me, storeId, date: b.date, staffIds: [...on], seen };
    // 发之前存进本机并读回核对：存不下就不发（回应丢了以后找不回原编号）
    if (!pending && !writePending(duty, req)) {
      setProblem(PENDING_NOT_SENT);
      return;
    }
    setPending(req);
    setBusy(true);
    setProblem(null);
    try {
      const r = await api.post<InspectorBoard>(PATH, { clientKey: req.clientKey, duty, staffIds: req.staffIds, seen: req.seen });
      writePending(duty, null);
      setPending(null);
      refresh();
      onSaved(r);
    } catch (e) {
      if (!isRejected(e)) {
        setProblem(UNSURE);
        return;
      }
      writePending(duty, null);
      setPending(null);
      if (e.code === 'INSPECTORS_CHANGED') {
        // 别人刚改过：显示库里现在的名单，再勾一遍
        setPicked(null);
        void q.refetch();
      }
      setProblem(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      width="max-w-xl"
      title={who}
      description={b ? `${b.date} 营业日 · 勾上的是今天的${who}；${words.status}的技师房、床位只派给他们，一键分配按床位均匀分` : '正在取本店康美部的员工…'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            关闭
          </Button>
          <Button loading={busy} disabled={!b || on.size > MAX_INSPECTORS} onClick={() => void save()} data-testid="insp-save">
            {pending && !busy ? '再试一次' : `保存（${on.size} 位）`}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2" data-testid="inspectors-dialog" data-duty={duty}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[10px] border border-line bg-paper-2 px-3 py-2" data-testid="insp-waiting">
          <span className="min-w-0 flex-1 text-[13px] text-ink-2">
            {waiting.length ? (
              <>
                <b className="num text-ink">
                  {words.status} {waiting.length} 间
                </b>
                还没派{who}：{waiting.slice(0, 12).join('、')}
                {waiting.length > 12 ? ' 等' : ''}
              </>
            ) : (
              `${words.status}的房间都有人在${words.verb}了`
            )}
          </span>
          <Button size="sm" loading={autoBusy} disabled={!waiting.length || !!autoBlock} onClick={() => void auto()} data-testid="room-clean-auto">
            一键分配
          </Button>
          {waiting.length > 0 && autoBlock && <span className="w-full text-[12px] text-ink-3">{autoBlock}</span>}
        </div>
        {autoNote && (
          <Notice tone={autoNote.ok ? 'success' : 'error'} title={autoNote.title} data-testid="insp-auto-note">
            {autoNote.detail}
          </Notice>
        )}
        {problem && <Notice tone="error" title={problem} />}
        {q.isError && <Notice tone="error" title="康美部的员工没取到：关掉再开一次" />}
        {b && b.staff.length === 0 && (
          <Notice tone="info" title="本店还没有康美部的员工">
            在「员工」里把岗位设成康美部（康美部负责人 / 康美部员工），或给账号加「康美部」职责，就会列在这里。
          </Notice>
        )}
        {b && !b.attendance && b.staff.length > 0 && <p className="text-[12.5px] text-ink-3">这家店最近没有考勤记录，康美部的员工都按在班算。</p>}
        {b?.staff.map((s) => {
          const yes = on.has(s.id);
          return (
            <label
              key={s.id}
              className={cn(
                'tap relative flex cursor-pointer touch-manipulation items-center gap-3 rounded-[10px] border px-3 py-2 transition-colors select-none',
                yes ? 'border-pine bg-pine-soft' : 'border-line bg-card hover:border-pine',
              )}
              data-testid={`insp-row-${s.id}`}
            >
              <input
                type="checkbox"
                className="size-4 accent-[var(--color-pine)]"
                checked={yes}
                disabled={!!pending}
                onChange={(e) => toggle(s.id, e.target.checked)}
                data-testid={`insp-check-${s.id}`}
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex flex-wrap items-center gap-1.5 text-[14px] font-semibold text-ink">
                  {s.name}
                  <span className="text-[12px] font-normal text-ink-3">{s.username}</span>
                  {b.attendance && !s.onDuty && <Badge tone="clay">没打上班卡</Badge>}
                  {s.inspector && <Badge tone="pine">今天的{who}</Badge>}
                </span>
                <span className="num text-[12.5px] text-ink-2">{inspectorLoadText(s, duty)}</span>
              </span>
            </label>
          );
        })}
        {on.size > MAX_INSPECTORS && <Notice tone="error" title={`${who}最多 ${MAX_INSPECTORS} 位`} />}
      </div>
    </Dialog>
  );
}
