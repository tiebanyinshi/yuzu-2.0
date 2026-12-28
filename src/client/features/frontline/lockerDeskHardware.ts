/**
 * 柜况新版：接柜锁的几样（照旧版 LockersPage.tsx、PhoneLockers.tsx，接口与「结果待确认」都是柚子现成的，docs/LOCKERS_V8149.md 第 3、6、7 节）：
 *   · F5 远程开柜（在用的柜再确认一次客人在场，确认以后重新取一次手牌板，再看还在不在用）；
 *   · F9 读卡、F10 写卡、清卡（发卡器；写之前先读一次认准芯片号，写卡清卡发请求以前记在本机 lockerPending，读卡核对出结论才去掉）；
 *   · 手机柜（自选柜）列表 10 秒一次，Enter 释放（点的那一刻记下谁占着，确认时还得是同一张才放）、F5 远程开。
 * 不弹窗：写原因、确认都在右下就地问；结果写进「刚刚」。没收到回话的不说没成：开柜到柜前看，写卡清卡读卡核对，释放等列表核对。
 */
import { useRef, useState } from 'react';
import type { BoardTag } from '@shared/frontdesk';
import {
  LOCKER_CLEAN_REASONS,
  LOCKER_CLOTHES_MODE_LABELS,
  LOCKER_MANUAL_SYNC_REASONS,
  releaseTargetFor,
  settleLockerCardPending,
  settleLockerSelectPending,
  type LockerCardPending,
  type LockerCardReadView,
  type LockerCardResult,
  type LockerCleanOpLookupResult,
  type LockerClothesMode,
  type LockerControllerInfo,
  type LockerModeResult,
  type LockerOpenResult,
  type LockerPending,
  type LockerSelectPending,
  type LockerSelectResult,
  type LockerSelectView,
  type LockerSyncOverview,
} from '@shared/lockers';
import { api, errorMessage, isRejected, notSentAsRejection, UncertainError } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { uuid } from '../../lib/utils';
import { lockerPending, useLockerPending } from '../frontdesk/lockerPending';
import type { useAsk } from './deskKit';
import { lockerCleanPending, resendableClean, useLockerCleanPending, type LockerCleanPending } from './lockerCleanPending';
import type { ReasonSpec } from './lockerDeskAsk';
import type { Recent } from './lockerDeskSide';

export type ControllerView = LockerControllerInfo & { reasons: string[]; cardReasons: string[]; selectReasons: string[]; syncReasons?: string[]; cleanReasons?: string[] };
type WriteResult = LockerCardResult & { code: string; boundTag: { id: number; code: string } | null };

const isCard = (p: LockerPending): p is LockerCardPending => p.op !== 'release';
const isSelect = (p: LockerPending): p is LockerSelectPending => p.op === 'release';
const NEED_TAGS = '要「维护手牌池」权限（店长、值班经理）';
const NEED_LOCKERS = '要「柜况与远程开柜」权限（前厅部、总经办、技术支持部或总裁）';
const NOT_SAVED = '本机记不下待核对记录，没有发：浏览器存不了数据（隐私窗口或存满了），换个普通窗口再试';

export function useLockerHardware(o: {
  kit: ReturnType<typeof useAsk>;
  askReason: (a: ReasonSpec) => Promise<string | null>;
  say: (r: Omit<Recent, 'at'>) => void;
  no: (title: string, body?: string) => void;
  storeId: number;
  staffId: number;
  staffName: string;
  canTags: boolean;
  canLockers: boolean;
  controller: ControllerView | null;
  /** 手牌板上这张牌此刻的样子（确认那一下再看一眼） */
  liveTag: (id: number) => BoardTag | null;
  /** 去服务端重新取一次手牌板，再看这张牌（确认开在用的柜那一下用）；取不回来给 undefined */
  freshTag: (id: number) => Promise<BoardTag | null | undefined>;
  liveCode: (code: string) => BoardTag | null;
  /** 有别的「结果待确认」没处理完：提示并返回 true */
  blocked: () => boolean;
  /** 出现新的「结果待确认」时展开右下待确认面板 */
  onUncertain?: () => void;
  /** 在不在手机柜页签（不在的时候不取列表） */
  phoneOn: boolean;
  /** 清洁完成或同步改了手牌状态后立刻刷新发卡台/柜况共用看板 */
  onBoardChanged?: () => void;
}) {
  const ctl = o.controller;
  const allPending = useLockerPending(o.storeId);
  const cardPending = allPending.filter(isCard);
  const selectPending = allPending.filter(isSelect);
  const cleanPending = useLockerCleanPending(o.storeId);
  const [card, setCard] = useState<LockerCardReadView | null>(null);
  const [busy, setBusy] = useState(false);
  const [phones, setPhones] = useState<LockerSelectView[] | null>(null);
  const [phoneFailed, setPhoneFailed] = useState<string | null>(null);
  const phonesRef = useRef<LockerSelectView[] | null>(null);
  phonesRef.current = phones;
  const [syncOverview, setSyncOverview] = useState<LockerSyncOverview | null>(null);
  const [syncFailed, setSyncFailed] = useState<string | null>(null);

  const loadSync = async (isLive: () => boolean = () => true) => {
    if (!ctl?.canSync) return;
    try {
      const r = await api.get<LockerSyncOverview>('/api/lockers/sync');
      if (!isLive()) return;
      setSyncOverview(r);
      setSyncFailed(null);
    } catch (e) {
      if (isLive()) setSyncFailed(errorMessage(e));
    }
  };
  useLivePoll(
    async (isLive) => {
      if (ctl?.canSync) await loadSync(isLive);
    },
    [ctl?.canSync, o.storeId],
    { intervalMs: 10_000 },
  );

  const loadPhones = async (isLive: () => boolean = () => true) => {
    if (!ctl?.canSelect) return;
    try {
      // 本机发出这次查询的时间：只拿在释放之后才发出的查询核对（都用本机的钟）
      const askedAt = new Date().toISOString();
      const r = await api.get<{ slots: LockerSelectView[] }>('/api/lockers/select');
      if (!isLive()) return;
      setPhones(r.slots);
      setPhoneFailed(null);
      const mine = lockerPending.list().filter((p): p is LockerSelectPending => p.storeId === o.storeId && isSelect(p));
      for (const check of settleLockerSelectPending(mine, r.slots, askedAt)) {
        lockerPending.remove(check.id);
        o.say({ title: check.text, code: null, tone: 'ok' });
      }
    } catch (e) {
      if (isLive()) setPhoneFailed(errorMessage(e));
    }
  };
  // 手机柜：在手机柜页签、或有没核对的释放时，10 秒取一次（照旧版 PhoneLockers）
  useLivePoll(
    async (isLive) => {
      if (ctl?.canSelect && (o.phoneOn || selectPending.length > 0)) await loadPhones(isLive);
    },
    [ctl?.canSelect, o.phoneOn, selectPending.length, o.storeId],
    { intervalMs: 10_000 },
  );

  const run = async <T>(fn: () => Promise<T>): Promise<T> => {
    setBusy(true);
    try {
      return await fn();
    } finally {
      setBusy(false);
    }
  };
  const confirm = async (title: string, prompt: string, yes: string, sub: string) =>
    (await o.kit.askFor({
      title,
      prompt,
      options: [
        { label: yes, sub, value: 'yes' },
        { label: '不做了', value: 'no' },
      ],
    })) === 'yes';

  // ── 发卡器 ──
  const needCard = () => {
    if (ctl?.canCard) return false;
    o.no('这家店还没有接发卡器', '读卡、写卡、清卡要柜锁桥配了发卡器（docs/LOCKERS_V8149.md 第 6 节）');
    return true;
  };
  /** 读发卡器上的卡（只读，不记审计）；读到的卡能给哪几条待核对的下结论 */
  const readEncoder = async (): Promise<LockerCardReadView | null> => {
    try {
      const c = await api.post<LockerCardReadView>('/api/lockers/card/read', {});
      setCard(c);
      for (const check of settleLockerCardPending(
        lockerPending.list().filter((p) => p.storeId === o.storeId),
        c,
      )) {
        lockerPending.remove(check.id);
        o.say({ title: check.text, code: null, tone: 'ok' });
      }
      return c;
    } catch (e) {
      o.say({ title: '读卡没有成功', body: errorMessage(e), code: null, tone: 'error' });
      return null;
    }
  };
  const readCard = async () => {
    if (needCard() || busy) return;
    const c = await run(readEncoder);
    if (!c) return;
    if (!c.ok) return o.say({ title: '发卡器上没读到卡', body: c.message, code: null, tone: 'warn' });
    o.say({
      title: c.code ? `读到卡 ${c.uid ?? ''}：柜 ${c.code}` : `读到卡 ${c.uid ?? ''}：空白卡`,
      body: [c.tag ? `芯片号绑的手牌 ${c.tag.code}` : '芯片号没绑手牌', c.mismatch ? '卡里的柜和绑的手牌对不上：重写这张卡或到后台「手牌」改绑' : ''].filter(Boolean).join('；'),
      code: c.code,
      tone: c.mismatch ? 'warn' : 'ok',
    });
  };

  const writeCard = async (t: BoardTag) => {
    if (needCard()) return;
    if (!o.canTags) return o.no(`写卡${NEED_TAGS}`, '请值班经理用自己的账号来写');
    if (o.blocked() || busy) return;
    const reason = await o.askReason({ title: `写卡 · 柜 ${t.code}`, pre: '把要写的手牌放在发卡器上（先读一次认准这张卡，再写）。', options: ctl?.cardReasons ?? [] });
    if (reason === null) return;
    if (o.liveTag(t.id)?.visit && !(await confirm(`写卡 · ${t.code} · 柜里有客人`, '写好的卡能开这个在用的柜。确认是给这位客人补发、重写？', '确认写卡', '记审计'))) {
      return o.say({ title: `没有写卡：柜 ${t.code}`, code: t.code, tone: 'warn' });
    }
    await run(async () => {
      const c = await readEncoder();
      if (!c) return;
      if (!c.ok || !c.uid) return o.say({ title: '发卡器上没有读得出芯片号的卡，没有写', body: c.message, code: t.code, tone: 'error' });
      const pendingId = uuid();
      if (!lockerPending.add({ id: pendingId, op: 'write', code: t.code, uid: c.uid, storeId: o.storeId, at: new Date().toISOString() }))
        return o.say({ title: '没有写卡', body: NOT_SAVED, code: t.code, tone: 'error' });
      try {
        const r = await api.post<WriteResult>(`/api/lockers/${t.id}/card/write`, { reason, uid: c.uid });
        if (!r.ok && r.uncertain)
          return o.say({
            title: `写卡结果待确认：柜 ${r.code}`,
            body: `${r.message}。记在右栏「发卡器」下面：把这张卡放上去按 F9 核对；没写成再写一次（写同一张卡没坏处）`,
            code: t.code,
            tone: 'warn',
          });
        lockerPending.remove(pendingId);
        if (!r.ok) return o.say({ title: `没写成柜 ${r.code} 的卡`, body: r.message, code: t.code, tone: 'error' });
        const bind = !r.uid
          ? ''
          : !r.boundTag
            ? `芯片号 ${r.uid} 还没绑手牌：到后台「手牌」绑到 ${r.code}，发牌时刷卡才认得`
            : r.boundTag.code !== r.code
              ? `芯片号 ${r.uid} 现在绑的是 ${r.boundTag.code}：到后台「手牌」改绑到 ${r.code}`
              : '';
        o.say({ title: `卡写好了：柜 ${r.code}（${reason}）`, body: [r.message, bind].filter(Boolean).join('；'), code: t.code, tone: bind ? 'warn' : 'ok' });
        void readEncoder();
      } catch (e) {
        if (e instanceof UncertainError)
          return o.say({
            title: `写卡结果待确认：柜 ${t.code}`,
            body: '没收到门店系统的回答，卡可能已经写了。记在右栏「发卡器」下面：把这张卡放上去按 F9 核对，不要当成没写成',
            code: t.code,
            tone: 'warn',
          });
        lockerPending.remove(pendingId);
        o.say({ title: '写卡没有成功', body: errorMessage(e), code: t.code, tone: 'error' });
      }
    });
  };

  const clearCard = async () => {
    if (needCard()) return;
    const uid = card?.ok ? card.uid : null;
    if (!uid) return o.no('先把卡放在发卡器上按 F9 读卡', '读到芯片号才能清');
    if (!o.canTags) return o.no(`清卡${NEED_TAGS}`, '请值班经理用自己的账号来清');
    if (o.blocked() || busy) return;
    const code = card?.code ?? null;
    const reason = await o.askReason({ title: `清卡 · 芯片号 ${uid}`, pre: code ? `卡里写的是柜 ${code}；清了以后它开不了任何柜。` : '卡里没写柜号（空白卡）。', options: ctl?.cardReasons ?? [] });
    if (reason === null) return;
    const inUse = code ? !!o.liveCode(code)?.visit : false;
    if (inUse && !(await confirm(`清卡 · ${uid} · 柜里有客人`, `这张卡现在能开在用的柜 ${code}，清了客人就开不了。确认是收回来的卡？`, '确认清卡', '记审计'))) {
      return o.say({ title: '没有清卡', code, tone: 'warn' });
    }
    const pendingId = uuid();
    if (!lockerPending.add({ id: pendingId, op: 'clear', uid, storeId: o.storeId, at: new Date().toISOString() })) return o.say({ title: '没有清卡', body: NOT_SAVED, code, tone: 'error' });
    await run(async () => {
      try {
        const r = await api.post<LockerCardResult>('/api/lockers/card/clear', { reason, uid });
        if (!r.ok && r.uncertain) return o.say({ title: `清卡结果待确认：芯片号 ${uid}`, body: `${r.message}。记在右栏「发卡器」下面：把这张卡放上去按 F9 核对；没清成再清一次`, code, tone: 'warn' });
        lockerPending.remove(pendingId);
        if (!r.ok) return o.say({ title: `没清成：芯片号 ${uid}`, body: r.message, code, tone: 'error' });
        setCard(null);
        o.say({ title: `卡清好了：芯片号 ${uid}（${reason}）`, body: `${code ? `原来写的是柜 ${code}；` : ''}清了以后它开不了任何柜。手牌和芯片号的绑定不动，在后台「手牌」改`, code, tone: 'ok' });
      } catch (e) {
        if (e instanceof UncertainError) {
          setCard(null);
          return o.say({ title: `清卡结果待确认：芯片号 ${uid}`, body: '没收到门店系统的回答，卡可能已经清了。记在右栏「发卡器」下面：把这张卡放上去按 F9 核对，不要当成没清成', code, tone: 'warn' });
        }
        lockerPending.remove(pendingId);
        o.say({ title: '清卡没有成功', body: errorMessage(e), code, tone: 'error' });
      }
    });
  };

  // ── 远程开柜（店主 2026-12-27：前厅部普通员工、负责人、技术支持部、总经办与总裁均可远程开柜） ──
  const openLocker = async (t: BoardTag) => {
    if (!ctl?.canOpen)
      return o.no(
        ctl?.driver === 'none' || !ctl ? '这家店还没有接智能柜锁控制器，不能远程开柜' : '接的柜锁不能远程开柜（单机锁只有发卡器）',
        '到柜前用手牌或管理卡开（docs/LOCKERS_V8149.md 第 3 节）',
      );
    if (!o.canLockers) return o.no(`${t.visit ? '开在用的柜' : '开柜'}${NEED_LOCKERS}`, '请由前厅部、技术支持部或管理层用自己的账号来开');
    if (o.blocked() || busy) return;
    const inUse = !!t.visit;
    const reason = await o.askReason({ title: `${inUse ? '开在用的柜' : '开柜'} ${t.code}`, pre: inUse ? '柜里有客人的东西。' : undefined, options: ctl.reasons });
    if (reason === null) return;
    if (inUse) {
      const yes = await confirm(`开在用的柜 ${t.code} · 再确认`, `柜里有客人的东西。客人本人在场、核对过身份再开（原因：${reason}）。`, '客人在场，确认开柜', '记审计，留你的名字');
      if (!yes) return o.say({ title: `没有开 ${t.code}`, code: t.code, tone: 'warn' });
    }
    await run(async () => {
      if (inUse) {
        // 确认以后去服务端重新取一次手牌板再看（不拿上一次 10 秒轮询的）：写原因、确认期间客人退了牌的不开
        const now = await o.freshTag(t.id);
        if (now === undefined) return o.say({ title: `没有开 ${t.code}：取不回最新的手牌板`, body: '看不准客人还在不在用，没有开；网络好了再按 F5', code: t.code, tone: 'error' });
        if (!now?.visit) return o.say({ title: `${t.code} 现在不是在用了（客人已经退牌），没有开`, body: '按普通开柜重来：再按 F5', code: t.code, tone: 'error' });
      }
      try {
        const r = await api.post<LockerOpenResult>(`/api/lockers/${t.id}/open`, { reason });
        if (r.opened) o.say({ title: `${r.code} 已开（${reason}）`, body: [r.message, inUse ? '在用的柜，记了你的名字' : ''].filter(Boolean).join('；'), code: t.code, tone: 'ok' });
        else if (r.uncertain) o.say({ title: `${r.code} 开没开结果待确认`, body: `${r.message}：请到柜前看一眼，不要当成没开`, code: t.code, tone: 'warn' });
        else o.say({ title: `${r.code} 没有开`, body: r.message, code: t.code, tone: 'error' });
      } catch (e) {
        if (e instanceof UncertainError) return o.say({ title: `${t.code} 开没开结果待确认`, body: '没收到门店系统的回答，柜门可能已经开了：请到柜前确认，不要当成没开', code: t.code, tone: 'warn' });
        o.say({ title: '远程开柜没有成功', body: errorMessage(e), code: t.code, tone: 'error' });
      }
    });
  };

  // ── 手机柜 ──
  const phoneOpen = async (s: LockerSelectView) => {
    if (!ctl?.canSelect) return o.no('这家店还没有接手机柜（自选柜）的锁');
    if (!o.canTags) return o.no(`远程开手机柜${NEED_TAGS}`);
    if (o.blocked() || busy) return;
    const reason = await o.askReason({ title: `远程开手机柜 ${s.no}`, pre: s.uid ? '有人占着：确认是本人要开（只开不释放）。' : '只开不释放。', options: ctl.selectReasons });
    if (reason === null) return;
    await run(async () => {
      try {
        const r = await api.post<LockerSelectResult>(`/api/lockers/select/${encodeURIComponent(s.no)}/open`, { reason });
        if (r.ok) o.say({ title: `手机柜 ${r.no} 已开（${reason}）`, body: `${r.message ? `${r.message}；` : ''}只开不释放：客人还能用手牌开`, code: null, tone: 'ok' });
        else if (r.uncertain) o.say({ title: `手机柜 ${r.no} 开没开结果待确认`, body: `${r.message}：请到柜前看一眼，不要当成没开`, code: null, tone: 'warn' });
        else o.say({ title: `手机柜 ${r.no} 没有开`, body: r.message, code: null, tone: 'error' });
      } catch (e) {
        if (e instanceof UncertainError) return o.say({ title: `手机柜 ${s.no} 开没开结果待确认`, body: '没收到门店系统的回答，柜门可能已经开了：请到柜前确认', code: null, tone: 'warn' });
        o.say({ title: '远程开手机柜没有成功', body: errorMessage(e), code: null, tone: 'error' });
      }
      void loadPhones();
    });
  };
  const phoneRelease = async (s: LockerSelectView) => {
    if (!ctl?.canSelect) return o.no('这家店还没有接手机柜（自选柜）的锁');
    if (!o.canTags) return o.no(`释放手机柜${NEED_TAGS}`);
    if (!s.uid) return o.no(`${s.no} 空着，不用释放`);
    if (o.blocked() || busy) return;
    // 点「释放」那一刻看到的是谁占着：写原因期间列表会刷新，确认时还得是同一张才放（Codex 审查 38bdb98）
    const snap = { no: s.no, uid: s.uid };
    const first = releaseTargetFor(snap, s);
    if (!first.ok) return o.say({ title: `没有释放手机柜 ${s.no}`, body: first.reason, code: null, tone: 'error' });
    const reason = await o.askReason({
      title: `释放手机柜 ${s.no}`,
      pre: s.issue === 'returned' ? '这张手牌已经退了还占着。' : s.issue === 'multi' ? '这张手牌占了不止一个。' : undefined,
      options: ctl.selectReasons,
    });
    if (reason === null) return;
    const yes = await confirm(
      `释放 ${s.no} · 柜里看过了吗`,
      `释放以后${s.holder ? `手牌 ${s.holder.code}` : '这张卡'}开不了它，柜子空出来给别的客人；先确认柜里没东西。`,
      '柜里没东西，释放',
      '记审计',
    );
    if (!yes) return o.say({ title: `没有释放 ${s.no}`, code: null, tone: 'warn' });
    const target = releaseTargetFor(snap, phonesRef.current?.find((x) => x.no === s.no) ?? null);
    if (!target.ok) return o.say({ title: `没有释放手机柜 ${s.no}`, body: `${target.reason}：看一眼现在的样子再决定`, code: null, tone: 'error' });
    const pendingId = uuid();
    if (!lockerPending.add({ id: pendingId, op: 'release', no: s.no, uid: target.uid, storeId: o.storeId, at: new Date().toISOString() }))
      return o.say({ title: `没有释放手机柜 ${s.no}`, body: NOT_SAVED, code: null, tone: 'error' });
    await run(async () => {
      try {
        const r = await api.post<LockerSelectResult>(`/api/lockers/select/${encodeURIComponent(s.no)}/release`, { reason, uid: target.uid });
        if (!r.ok && r.uncertain) {
          o.say({ title: `释放手机柜 ${r.no} 结果待确认`, body: `${r.message}；列表刷新后自动核对`, code: null, tone: 'warn' });
        } else {
          lockerPending.remove(pendingId);
          o.say(
            r.ok
              ? { title: `手机柜 ${r.no} 释放了（${reason}）`, body: '占着它的手牌不能再开它', code: null, tone: 'ok' }
              : { title: `手机柜 ${r.no} 没有释放`, body: r.message, code: null, tone: 'error' },
          );
        }
      } catch (e) {
        if (e instanceof UncertainError) o.say({ title: `释放手机柜 ${s.no} 结果待确认`, body: '没收到门店系统的回答，可能已经释放了；列表刷新后自动核对，不要当成没释放', code: null, tone: 'warn' });
        else {
          lockerPending.remove(pendingId);
          o.say({ title: '释放手机柜没有成功', body: errorMessage(e), code: null, tone: 'error' });
        }
      }
      void loadPhones();
    });
  };

  // ── 泰格 V4.0 衣柜同步（手动暖光解锁/蓝光待清/灭灯关锁、清洁完成、对账、失败重试） ──
  const syncClothes = async (t: BoardTag, mode: LockerClothesMode) => {
    if (!ctl?.canSync) return o.no('这家店还没有接泰格衣柜同步能力（LOCKER_CAPABILITIES 需含 sync）');
    if (!o.canLockers) return o.no(`同步衣柜锁${NEED_LOCKERS}`);
    if (o.blocked() || busy) return;
    const label = LOCKER_CLOTHES_MODE_LABELS[mode];
    const pre =
      mode === 'in'
        ? '下发泰格「进场暖光」后，柜灯暖色常亮，客人手牌随时可刷开这个衣柜。'
        : mode === 'out'
          ? '下发泰格「离场蓝光待清洁」后，柜灯蓝光常亮提醒服务员清扫，发卡台将拦下此柜不可发新客。'
          : '下发泰格「空闲灭灯」后，柜灯熄灭并关锁（手牌不可开），待清洁状态会同步恢复为空闲可发。';
    const reason = await o.askReason({
      title: `手动同步 ${t.code} → ${label}`,
      pre,
      options: ctl.syncReasons?.length ? ctl.syncReasons : [...LOCKER_MANUAL_SYNC_REASONS],
    });
    if (reason === null) return;
    await run(async () => {
      try {
        const r = await api.post<LockerModeResult>(`/api/lockers/${t.id}/sync`, { mode, reason });
        if (r.ok) o.say({ title: `${t.code} 已同步为${label}（${reason}）`, body: r.message, code: t.code, tone: 'ok' });
        else if (r.uncertain) o.say({ title: `${t.code} 同步结果待确认`, body: `${r.message}；稍后点「立即对账状态」核对`, code: t.code, tone: 'warn' });
        else o.say({ title: `${t.code} 同步没成功`, body: r.message, code: t.code, tone: 'error' });
      } catch (e) {
        if (e instanceof UncertainError) {
          o.say({ title: `${t.code} 同步结果待确认`, body: '没收到门店系统的回答，柜锁可能已经切好：请点「立即对账状态」核对', code: t.code, tone: 'warn' });
        } else {
          o.say({ title: `${t.code} 同步失败`, body: errorMessage(e), code: t.code, tone: 'error' });
        }
      }
      o.onBoardChanged?.();
      void loadSync();
    });
  };

  const formatCleanSummary = (label: string, cleanedCodes: readonly string[], reason: string) => ({
    title: cleanedCodes.length ? `${label}：${cleanedCodes.length} 个已灭灯锁柜并恢复空闲（${reason}）` : `${label}：本次没有待清洁的柜子`,
    body: cleanedCodes.length ? `已恢复：${cleanedCodes.slice(0, 12).join('、')}${cleanedCodes.length > 12 ? ` 等 ${cleanedCodes.length} 个` : ''}` : undefined,
  });

  const cleanOne = async (t: BoardTag) => {
    if (!o.canLockers) return o.no(`标记清洁完成${NEED_LOCKERS}`);
    if (t.visit) return o.no(`${t.code} 正在使用中`, '客人在用的柜不能标清洁完成');
    if (t.serviceStatus !== 'cleaning') return o.no(`${t.code} 现在不是待清洁状态`);
    if (o.blocked() || busy) return;
    const reason = await o.askReason({
      title: `清洁完成 ${t.code}（灭灯锁柜并恢复空闲）`,
      pre: ctl?.canSync ? '确认已清扫完毕：系统将把该柜恢复为空闲可发，并向泰格下发「空闲灭灯关锁」。' : '确认已清扫完毕：该柜将恢复为空闲可发。',
      options: ctl?.cleanReasons?.length ? ctl.cleanReasons : [...LOCKER_CLEAN_REASONS],
    });
    if (reason === null) return;
    const clientKey = uuid();
    const rec: LockerCleanPending = {
      clientKey,
      storeId: o.storeId,
      staffId: o.staffId,
      staffName: o.staffName.slice(0, 40),
      opKind: 'single',
      tagId: t.id,
      code: t.code,
      zoneKey: null,
      zoneName: '',
      excludeCodes: [],
      reason,
      at: new Date().toISOString(),
    };
    if (!lockerCleanPending.add(rec)) return o.say({ title: `没有标记清洁完成：${t.code}`, body: NOT_SAVED, code: t.code, tone: 'error' });
    await run(async () => {
      try {
        const r = await api.post<{ tagId: number; code: string; synced: LockerModeResult | null; replayed?: boolean }>(`/api/lockers/${t.id}/cleaned`, { clientKey, reason });
        lockerCleanPending.remove(clientKey);
        const syncMsg = r.synced ? (r.synced.ok ? r.synced.message : `泰格灭灯锁柜待补偿：${r.synced.message}`) : '已恢复空闲，发卡台可发';
        o.say({
          title: `${r.code} 清洁完成（${reason}）`,
          body: syncMsg,
          code: t.code,
          tone: r.synced && !r.synced.ok ? 'warn' : 'ok',
        });
      } catch (raw) {
        const e = notSentAsRejection(raw);
        if (isRejected(e)) {
          lockerCleanPending.remove(clientKey);
          o.say({ title: `清洁完成失败：${t.code}`, body: e.message, code: t.code, tone: 'error' });
        } else {
          o.onUncertain?.();
          o.say({
            title: `结果待确认：清洁完成 ${t.code}`,
            body: '没收到门店系统的回答，可能已经生效。原操作编号已保留在右下「结果待确认」，请点「查回结果」「原样重提」或「确认作废」',
            code: t.code,
            tone: 'warn',
          });
        }
      }
      o.onBoardChanged?.();
      void loadSync();
    });
  };

  const cleanZone = async (zoneKey: string, zoneName: string, cleaningTags: readonly BoardTag[]) => {
    if (!o.canLockers) return o.no(`本区清扫完${NEED_LOCKERS}`);
    if (!cleaningTags.length) return o.no(`${zoneName} 当前没有待清洁的柜子`);
    if (o.blocked() || busy) return;
    const reason = await o.askReason({
      title: `${zoneName} 全部清扫完（共 ${cleaningTags.length} 个待清洁）`,
      pre: ctl?.canSync
        ? `将把 ${zoneName} 全部 ${cleaningTags.length} 个待清洁柜恢复为空闲可发，并同步向泰格下发「空闲灭灯关锁」。`
        : `将把 ${zoneName} 全部 ${cleaningTags.length} 个待清洁柜恢复为空闲可发。`,
      options: ctl?.cleanReasons?.length ? ctl.cleanReasons : [...LOCKER_CLEAN_REASONS],
    });
    if (reason === null) return;
    const clientKey = uuid();
    const rec: LockerCleanPending = {
      clientKey,
      storeId: o.storeId,
      staffId: o.staffId,
      staffName: o.staffName.slice(0, 40),
      opKind: 'zone',
      tagId: null,
      code: null,
      zoneKey,
      zoneName: zoneName.slice(0, 40),
      excludeCodes: [],
      reason,
      at: new Date().toISOString(),
    };
    if (!lockerCleanPending.add(rec)) return o.say({ title: `没有执行 ${zoneName} 清扫完`, body: NOT_SAVED, code: null, tone: 'error' });
    await run(async () => {
      try {
        const r = await api.post<{ cleanedCodes: string[]; skippedCodes: string[]; zoneKey: string; replayed?: boolean }>('/api/lockers/zones/cleaned', {
          clientKey,
          zoneKey,
          excludeCodes: [],
          reason,
        });
        lockerCleanPending.remove(clientKey);
        o.say({ ...formatCleanSummary(`${zoneName} 清扫完成`, r.cleanedCodes, reason), code: null, tone: 'ok' });
      } catch (raw) {
        const e = notSentAsRejection(raw);
        if (isRejected(e)) {
          lockerCleanPending.remove(clientKey);
          o.say({ title: `${zoneName} 清扫完成失败`, body: e.message, code: null, tone: 'error' });
        } else {
          o.onUncertain?.();
          o.say({
            title: `结果待确认：${zoneName} 清扫完`,
            body: '没收到门店系统的回答，可能已经生效。原操作编号已保留在右下「结果待确认」，请点「查回结果」「原样重提」或「确认作废」',
            code: null,
            tone: 'warn',
          });
        }
      }
      o.onBoardChanged?.();
      void loadSync();
    });
  };

  const settleCleanLookup = (item: LockerCleanPending, res: LockerCleanOpLookupResult): boolean => {
    const label = item.opKind === 'single' ? `清洁完成 ${item.code}` : `${item.zoneName} 清扫完`;
    if (res.found && res.op) {
      lockerCleanPending.remove(item.clientKey);
      o.say({ ...formatCleanSummary(`已查回（已生效）：${label}`, res.op.cleanedCodes, res.op.reason), code: item.code, tone: 'ok' });
      o.onBoardChanged?.();
      void loadSync();
      return true;
    }
    if (res.abandoned) {
      lockerCleanPending.remove(item.clientKey);
      o.say({ title: `已查回：${label} 已确认作废`, body: '原编号不会再生效；如需继续请重新操作', code: item.code, tone: 'warn' });
      return true;
    }
    return false;
  };

  const lookupCleanPending = async (item: LockerCleanPending) => {
    if (busy) return;
    await run(async () => {
      try {
        const res = await api.get<LockerCleanOpLookupResult>(`/api/lockers/clean-ops/${encodeURIComponent(item.clientKey)}`);
        if (!settleCleanLookup(item, res)) {
          const label = item.opKind === 'single' ? `清洁完成 ${item.code}` : `${item.zoneName} 清扫完`;
          o.say({
            title: `暂未查到：${label}`,
            body: '服务端暂未查到该操作编号，不能断定未生效；可点「原样重提」复用同一编号重发，或点「确认作废」登记作废后再重填',
            code: item.code,
            tone: 'warn',
          });
        }
      } catch (e) {
        o.say({ title: '查回清洁操作失败', body: errorMessage(e), code: item.code, tone: 'error' });
      }
    });
  };

  const resendCleanPending = async (shown: LockerCleanPending) => {
    if (busy) return;
    const orig = lockerCleanPending.list().some((x) => x.clientKey === shown.clientKey) ? resendableClean(shown, o.staffId) : null;
    if (!orig) {
      return o.no('这一笔不能在这里按原内容重提', '只有本页本次打开后由你自己记下且内容未被改过的才能重提；请先点「查回结果」或「确认作废」');
    }
    const label = orig.opKind === 'single' ? `清洁完成 ${orig.code}` : `${orig.zoneName} 清扫完`;
    await run(async () => {
      try {
        if (orig.opKind === 'single') {
          const r = await api.post<{ tagId: number; code: string; synced: LockerModeResult | null; replayed?: boolean }>(`/api/lockers/${orig.tagId}/cleaned`, {
            clientKey: orig.clientKey,
            reason: orig.reason,
          });
          lockerCleanPending.remove(orig.clientKey);
          o.say({
            title: `原样重提成功：${r.code} 清洁完成（${orig.reason}）`,
            body: r.replayed ? '服务端已按原操作编号返回第一次结果（未重复清扫）' : r.synced?.message || '已恢复空闲，发卡台可发',
            code: orig.code,
            tone: 'ok',
          });
        } else {
          const r = await api.post<{ cleanedCodes: string[]; skippedCodes: string[]; zoneKey: string; replayed?: boolean }>('/api/lockers/zones/cleaned', {
            clientKey: orig.clientKey,
            zoneKey: orig.zoneKey,
            excludeCodes: orig.excludeCodes,
            reason: orig.reason,
          });
          lockerCleanPending.remove(orig.clientKey);
          const summary = formatCleanSummary(`原样重提成功：${orig.zoneName} 清扫完成`, r.cleanedCodes, orig.reason);
          o.say({
            title: summary.title,
            body: [r.replayed ? '服务端已按原操作编号返回第一次结果（未波及后续新脏柜）' : '', summary.body].filter(Boolean).join('；') || undefined,
            code: null,
            tone: 'ok',
          });
        }
        o.onBoardChanged?.();
        void loadSync();
      } catch (raw) {
        // 重提被拒也不能断定原操作未生效（AGENTS.md）：立刻查回服务端确认是否已落库或已作废
        try {
          const check = await api.get<LockerCleanOpLookupResult>(`/api/lockers/clean-ops/${encodeURIComponent(orig.clientKey)}`);
          if (settleCleanLookup(orig, check)) return;
        } catch {
          // 查回也不通，保持待确认
        }
        o.say({
          title: `原样重提结果待确认：${label}`,
          body: `${errorMessage(raw)}。仍不能断定原操作未生效，记录已保留；可再次「查回结果」或点「确认作废」`,
          code: orig.code,
          tone: 'warn',
        });
      }
    });
  };

  const abandonCleanPending = async (item: LockerCleanPending) => {
    if (busy) return;
    const label = item.opKind === 'single' ? `清洁完成 ${item.code}` : `${item.zoneName} 清扫完`;
    await run(async () => {
      try {
        const res = await api.post<LockerCleanOpLookupResult>(`/api/lockers/clean-ops/${encodeURIComponent(item.clientKey)}/abandon`, {});
        if (res.found && res.op) {
          lockerCleanPending.remove(item.clientKey);
          o.say({ ...formatCleanSummary(`原操作已生效（未作废）：${label}`, res.op.cleanedCodes, res.op.reason), code: item.code, tone: 'ok' });
          o.onBoardChanged?.();
          void loadSync();
          return;
        }
        if (res.abandoned) {
          lockerCleanPending.remove(item.clientKey);
          o.say({ title: `已确认作废：${label}`, body: '服务端已登记该操作编号作废，原请求即使迟到也会被拒绝；如需继续请重新操作', code: item.code, tone: 'warn' });
          return;
        }
        o.say({ title: `未确认作废：${label}`, body: '该编号可能属于其他记录，请先点「查回结果」核对', code: item.code, tone: 'warn' });
      } catch (e) {
        o.say({ title: `确认作废失败：${label}`, body: errorMessage(e), code: item.code, tone: 'error' });
      }
    });
  };

  const reconcileClothes = async (pullCards: boolean) => {
    if (!ctl?.canSync) return o.no('这家店还没有接泰格衣柜同步能力（LOCKER_CAPABILITIES 需含 sync）');
    if (!o.canLockers) return o.no(`拉取泰格状态${NEED_LOCKERS}`);
    if (busy) return;
    await run(async () => {
      try {
        const r = await api.post<LockerSyncOverview>('/api/lockers/sync/reconcile', { pullCards });
        setSyncOverview(r);
        setSyncFailed(null);
        o.onBoardChanged?.();
        const s = r.summary;
        const warn = s.fault + s.modeMismatch + s.cardMismatch + s.failed;
        o.say({
          title: pullCards ? '已与泰格核对全店状态与芯片号' : '已拉取泰格全店衣柜状态',
          body: `共 ${s.total} 个 · 已同步 ${s.synced} · 失败/待重试 ${s.failed + s.pending} · 锁故障 ${s.fault} · 锁态不一致 ${s.modeMismatch}${pullCards ? ` · 芯片号不一致 ${s.cardMismatch}` : ''}`,
          code: null,
          tone: warn > 0 ? 'warn' : 'ok',
        });
      } catch (e) {
        o.say({ title: '拉取泰格状态失败', body: errorMessage(e), code: null, tone: 'error' });
      }
    });
  };

  const retryFailedSync = async () => {
    if (!ctl?.canSync) return o.no('这家店还没有接泰格衣柜同步能力（LOCKER_CAPABILITIES 需含 sync）');
    if (!o.canLockers) return o.no(`重试同步${NEED_LOCKERS}`);
    if (busy) return;
    await run(async () => {
      try {
        const r = await api.post<{ attempted: number; succeeded: number; failed: number }>('/api/lockers/sync/retry', {});
        o.say({
          title: r.attempted === 0 ? '当前没有待重试的衣柜同步' : `补发泰格衣柜同步：成功 ${r.succeeded} / ${r.attempted}`,
          body: r.failed > 0 ? `仍有 ${r.failed} 个没成功，请检查泰格 9001 接口网络后重试` : undefined,
          code: null,
          tone: r.failed > 0 ? 'warn' : 'ok',
        });
      } catch (e) {
        o.say({ title: '重试同步失败', body: errorMessage(e), code: null, tone: 'error' });
      }
      void loadSync();
    });
  };

  return {
    card,
    busy,
    phones,
    phoneFailed,
    cardPending,
    selectPending,
    cleanPending,
    syncOverview,
    syncFailed,
    readCard,
    writeCard,
    clearCard,
    openLocker,
    phoneOpen,
    phoneRelease,
    loadPhones,
    loadSync,
    syncClothes,
    cleanOne,
    cleanZone,
    lookupCleanPending,
    resendCleanPending,
    abandonCleanPending,
    reconcileClothes,
    retryFailedSync,
  };
}
