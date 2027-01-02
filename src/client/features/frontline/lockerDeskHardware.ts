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
  LOCKER_CLOTHES_MODE_LABELS,
  LOCKER_CONSUMPTION_REASONS,
  LOCKER_MANUAL_SYNC_REASONS,
  releaseTargetFor,
  summarizeLockerSync,
  settleLockerCardPending,
  settleLockerSelectPending,
  type LockerCardPending,
  type LockerCardReadView,
  type LockerCardResult,
  type LockerClothesMode,
  type LockerControllerInfo,
  type LockerModeResult,
  type LockerOpenResult,
  type LockerPending,
  type LockerRetryResult,
  type LockerSelectPending,
  type LockerSelectResult,
  type LockerSelectView,
  type LockerSyncOverview,
} from '@shared/lockers';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp, useErpPending } from '../../lib/erpPending';
import { PENDING_STORAGE_HELP } from '../../lib/pendingStorage';
import { useLivePoll } from '../../lib/livePoll';
import { serverNowMs } from '../../lib/serverClock';
import { uuid } from '../../lib/utils';
import { lockerPending, useLockerPending } from '../frontdesk/lockerPending';
import type { useAsk } from './deskKit';
import type { ReasonSpec } from './lockerDeskAsk';
import { retrySyncText } from './lockerDeskModel';
import type { Recent } from './lockerDeskSide';
import { ASK_TAGS, NEED_TAGS } from './tagPoolAccess';

export type ControllerView = LockerControllerInfo & { reasons: string[]; cardReasons: string[]; selectReasons: string[]; syncReasons?: string[] };
type WriteResult = LockerCardResult & { code: string; boundTag: { id: number; code: string } | null };

const isCard = (p: LockerPending): p is LockerCardPending => p.op !== 'release';
const isSelect = (p: LockerPending): p is LockerSelectPending => p.op === 'release';
const NEED_LOCKERS = '要「柜况与远程开柜」权限（前厅部、总经办、技术支持部或总裁）';

export function useLockerHardware(o: {
  kit: ReturnType<typeof useAsk>;
  askReason: (a: ReasonSpec) => Promise<string | null>;
  say: (r: Omit<Recent, 'at'>) => void;
  no: (title: string, body?: string) => void;
  storeId: number;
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
  /** 在不在手机柜页签（不在的时候不取列表） */
  phoneOn: boolean;
}) {
  const ctl = o.controller;
  const allPending = useLockerPending(o.storeId);
  const cardPending = allPending.filter(isCard);
  const selectPending = allPending.filter(isSelect);
  const cleanPending = useErpPending(['locker_clean']);
  const [card, setCard] = useState<LockerCardReadView | null>(null);
  const [busy, setBusy] = useState(false);
  const [phones, setPhones] = useState<LockerSelectView[] | null>(null);
  const [phoneFailed, setPhoneFailed] = useState<string | null>(null);
  const phonesRef = useRef<LockerSelectView[] | null>(null);
  phonesRef.current = phones;
  const [syncOverview, setSyncOverview] = useState<LockerSyncOverview | null>(null);
  const [syncFailed, setSyncFailed] = useState<string | null>(null);

  const loadSync = async (isLive: () => boolean = () => true) => {
    if (!o.canLockers) return;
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
      if (o.canLockers) await loadSync(isLive);
    },
    [o.canLockers, ctl?.canSync, o.storeId],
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
      // 写原因那一下回车按重了，不算看过这一句（内测复盘，2027-01-01）
      settle: true,
    })) === 'yes';

  // ── 发卡器 ──
  const needCard = () => {
    if (ctl?.canCard) return false;
    o.no('这家店还没有接发卡器', '读卡、写卡和清卡需要先在柜锁桥上配置发卡器');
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
    if (!o.canTags) return o.no(`写卡${NEED_TAGS}`, ASK_TAGS);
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
        return o.say({ title: '没有写卡', body: PENDING_STORAGE_HELP, code: t.code, tone: 'error' });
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
    if (!o.canTags) return o.no(`清卡${NEED_TAGS}`, ASK_TAGS);
    if (o.blocked() || busy) return;
    const code = card?.code ?? null;
    const reason = await o.askReason({ title: `清卡 · 芯片号 ${uid}`, pre: code ? `卡里写的是柜 ${code}；清了以后它开不了任何柜。` : '卡里没写柜号（空白卡）。', options: ctl?.cardReasons ?? [] });
    if (reason === null) return;
    const inUse = code ? !!o.liveCode(code)?.visit : false;
    if (inUse && !(await confirm(`清卡 · ${uid} · 柜里有客人`, `这张卡现在能开在用的柜 ${code}，清了客人就开不了。确认是收回来的卡？`, '确认清卡', '记审计'))) {
      return o.say({ title: '没有清卡', code, tone: 'warn' });
    }
    const pendingId = uuid();
    if (!lockerPending.add({ id: pendingId, op: 'clear', uid, storeId: o.storeId, at: new Date().toISOString() })) return o.say({ title: '没有清卡', body: PENDING_STORAGE_HELP, code, tone: 'error' });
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
    if (!ctl?.canOpen) return o.no(ctl?.driver === 'none' || !ctl ? '这家店还没有接智能柜锁控制器，不能远程开柜' : '接的柜锁不能远程开柜（单机锁只有发卡器）', '到柜前用手牌或管理卡开');
    if (!o.canLockers) return o.no(`${t.visit ? '开在用的柜' : '开柜'}${NEED_LOCKERS}`, '请由前厅部、技术支持部或管理层用自己的账号来开');
    if (o.blocked() || busy) return;
    const inUse = !!t.visit;
    const reason = await o.askReason({ title: `${inUse ? '开在用的柜' : '开柜'} ${t.code}`, pre: inUse ? '柜里有客人的东西。' : undefined, options: ctl.reasons });
    if (reason === null) return;
    // 柜里有客人的先确认本人在场，再去服务端重新取一次手牌板看（不拿上一次 10 秒轮询的）：写原因、确认期间客人退了牌的不开；
    // 空柜刚好这一会儿发给了客人、换了一位客人的，照样要确认本人在场（内测复盘，2027-01-01：原来按 F5 那一刻就定下是空柜，问也不问就开了）
    let guest = t.visit?.id ?? null;
    for (;;) {
      if (guest !== null) {
        const yes = await confirm(`开在用的柜 ${t.code} · 再确认`, `柜里有客人的东西。客人本人在场、核对过身份再开（原因：${reason}）。`, '客人在场，确认开柜', '记审计，留你的名字');
        if (!yes) return o.say({ title: `没有开 ${t.code}`, code: t.code, tone: 'warn' });
      }
      const now = await run(() => o.freshTag(t.id));
      if (now === undefined) return o.say({ title: `没有开 ${t.code}：取不回最新的手牌板`, body: '看不准客人还在不在用，没有开；网络好了再按 F5', code: t.code, tone: 'error' });
      const nowGuest = now?.visit?.id ?? null;
      if (nowGuest === guest) break;
      if (nowGuest === null) return o.say({ title: `${t.code} 现在不是在用了（客人已经退牌），没有开`, body: '按普通开柜重来：再按 F5', code: t.code, tone: 'error' });
      guest = nowGuest;
    }
    await run(async () => {
      try {
        const r = await api.post<LockerOpenResult>(`/api/lockers/${t.id}/open`, { reason });
        if (r.opened) o.say({ title: `${r.code} 已开（${reason}）`, body: [r.message, guest !== null ? '在用的柜，记了你的名字' : ''].filter(Boolean).join('；'), code: t.code, tone: 'ok' });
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
    if (!o.canTags) return o.no(`远程开手机柜${NEED_TAGS}`, ASK_TAGS);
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
    if (!o.canTags) return o.no(`释放手机柜${NEED_TAGS}`, ASK_TAGS);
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
      return o.say({ title: `没有释放手机柜 ${s.no}`, body: PENDING_STORAGE_HELP, code: null, tone: 'error' });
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

  // ── 泰格 V4.0 衣柜同步（手动解锁/关锁、对账、失败重试） ──
  const syncClothes = async (t: BoardTag, mode: LockerClothesMode) => {
    if (!ctl?.canSync) return o.no('这家店还没有接泰格衣柜同步能力（LOCKER_CAPABILITIES 需含 sync）');
    if (!o.canLockers) return o.no(`同步衣柜锁${NEED_LOCKERS}`);
    if (o.blocked() || busy) return;
    const label = LOCKER_CLOTHES_MODE_LABELS[mode];
    const reason = await o.askReason({
      title: `手动同步 ${t.code} → ${label}`,
      pre:
        mode === 'in'
          ? '下发泰格「进场模式」后，客人手牌随时可刷开这个衣柜。'
          : mode === 'consumption'
            ? '下发泰格「消费禁开模式」后，在店期间手牌暂不可开衣柜（用于风控或催结账），解除禁开后恢复正常使用。'
            : '下发泰格「空闲模式」后，客人手牌将不能再开这个衣柜。',
      options: mode === 'consumption' ? [...LOCKER_CONSUMPTION_REASONS] : ctl.syncReasons?.length ? ctl.syncReasons : [...LOCKER_MANUAL_SYNC_REASONS],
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
      void loadSync();
    });
  };

  const reconcileClothes = async (pullCards = false) => {
    if (!ctl?.canSync) return o.no('这家店还没有接泰格衣柜同步能力（LOCKER_CAPABILITIES 需含 sync）');
    if (!o.canLockers) return o.no(`拉取泰格状态${NEED_LOCKERS}`);
    if (busy) return;
    await run(async () => {
      try {
        const r = await api.post<LockerSyncOverview>('/api/lockers/sync/reconcile', { pullCards });
        setSyncOverview(r);
        setSyncFailed(null);
        const s = summarizeLockerSync(r.items, r.enabled, serverNowMs());
        const actionable = s.modeMismatch + s.failed + s.pending + s.fault + s.stale + s.missing;
        o.say({
          title: '已刷新衣柜锁况',
          body: `共 ${s.total} 个 · 指令已同步 ${s.synced} · 锁正常 ${s.ok} · 未回报 ${s.missing} · 已过期 ${s.stale} · 锁离线 ${s.commFault} · 锁异常 ${s.lockFault}${s.consumptionLocked ? ` · 消费禁开 ${s.consumptionLocked}` : ''}${s.needsCleaning ? ` · 待打扫 ${s.needsCleaning}` : ''}`,
          code: null,
          tone: actionable > 0 ? 'warn' : 'ok',
        });
      } catch (e) {
        o.say({ title: '拉取泰格状态失败', body: errorMessage(e), code: null, tone: 'error' });
      }
    });
  };

  /** 前台自主刷新单柜清洁状态（无需泰格实体清洁卡，带操作编号与待确认恢复链路） */
  const setLockerCleaning = async (t: BoardTag, dirty: boolean) => {
    if (!o.canLockers) return o.no(`刷新衣柜清洁状态${NEED_LOCKERS}`);
    if (o.blocked() || busy) return;
    if (t.visit) return o.no(`${t.code} 有客人在用，退牌后再刷新清洁状态`);
    const key = uuid();
    const label = dirty ? `标 ${t.code} 为待打扫` : `标 ${t.code} 为已打扫`;
    await run(async () => {
      try {
        await sendErpOp<{ ok: true; opId: number; updated: number; codes: string[] }>({
          key,
          type: 'locker_clean',
          method: 'POST',
          url: `/api/lockers/${t.id}/${dirty ? 'dirty' : 'clean'}`,
          body: { clientKey: key },
          summary: label,
          staffName: o.staffName,
        });
        o.say({
          title: dirty ? `${t.code} 已标为待打扫` : `${t.code} 已刷新为已打扫`,
          body: dirty ? '打扫完成后可点「标为已打扫」或按 F7 本区一键刷新' : '已更新清洁记录，发牌前请核对柜况',
          code: t.code,
          tone: 'ok',
        });
        await loadSync();
      } catch (e) {
        if (e instanceof UncertainError) {
          o.say({ title: `结果待确认：${label}`, body: '没收到门店系统的回答，已记入待确认栏，可查结果、按原内容重提或确认作废', code: t.code, tone: 'warn' });
        } else {
          o.say({ title: `${t.code} 刷新清洁状态失败`, body: errorMessage(e), code: t.code, tone: 'error' });
        }
      }
    });
  };

  /** F7 本区一键刷新全部待打扫空柜为「已打扫」（无需泰格实体清洁卡，带操作编号与待确认恢复） */
  const cleanZoneLockers = async (zoneLabel: string, dirtyTags: readonly BoardTag[]) => {
    if (!o.canLockers) return o.no(`刷新衣柜清洁状态${NEED_LOCKERS}`);
    if (o.blocked() || busy) return;
    const targets = dirtyTags.filter((t) => !t.visit);
    if (!targets.length) {
      return o.no(`${zoneLabel}当前没有待打扫的衣柜`, '客人结账或换牌离场后会自动标为待打扫，也可选中空柜手动标为待打扫');
    }
    const sample = targets
      .slice(0, 5)
      .map((t) => t.code)
      .join('、');
    const yes = await confirm(
      `本区打扫完 · ${zoneLabel}（${targets.length} 个）`,
      `把 ${zoneLabel} 待打扫的 ${targets.length} 个空柜（${sample}${targets.length > 5 ? ' 等' : ''}）全部刷新为「已打扫」？（无需实体清洁卡）`,
      '确认全部已打扫',
      '记审计',
    );
    if (!yes) return o.say({ title: `没有刷新 ${zoneLabel} 清洁状态`, code: null, tone: 'warn' });
    const key = uuid();
    const label = `${zoneLabel}批量已打扫（${targets.length} 个）`;
    await run(async () => {
      try {
        const r = await sendErpOp<{ ok: true; opId: number; updated: number; codes: string[] }>({
          key,
          type: 'locker_clean',
          method: 'POST',
          url: '/api/lockers/clean-batch',
          body: { clientKey: key, tagIds: targets.map((t) => t.id) },
          summary: label,
          staffName: o.staffName,
        });
        o.say({
          title: `${zoneLabel} 已刷新 ${r.updated} 个衣柜为已打扫`,
          body: r.codes.length ? `${r.codes.slice(0, 6).join('、')}${r.codes.length > 6 ? ' 等' : ''}` : undefined,
          code: r.codes[0] ?? null,
          tone: 'ok',
        });
        await loadSync();
      } catch (e) {
        if (e instanceof UncertainError) {
          o.say({ title: `结果待确认：${label}`, body: '没收到门店系统的回答，已记入待确认栏，可查结果、按原内容重提或确认作废', code: null, tone: 'warn' });
        } else {
          o.say({ title: '本区刷新清洁状态失败', body: errorMessage(e), code: null, tone: 'error' });
        }
      }
    });
  };

  const retryFailedSync = async () => {
    if (!ctl?.canSync) return o.no('这家店还没有接泰格衣柜同步能力（LOCKER_CAPABILITIES 需含 sync）');
    if (!o.canLockers) return o.no(`重试同步${NEED_LOCKERS}`);
    if (busy) return;
    await run(async () => {
      try {
        const r = await api.post<LockerRetryResult>('/api/lockers/sync/retry', {});
        o.say({ ...retrySyncText(r), code: null });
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
    reconcileClothes,
    retryFailedSync,
    setLockerCleaning,
    cleanZoneLockers,
  };
}
