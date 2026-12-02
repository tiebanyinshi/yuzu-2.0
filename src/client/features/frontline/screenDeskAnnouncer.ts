// 大屏新版「上钟播报」那块屏的声音：照旧版播报条（clockroom/Announcer.tsx）的规矩，搬成一个 hook 给新版页面用。
//   · 只有登记成「主播报终端」的这一个浏览器念（POST /api/clockroom/announcer：claim / release / heartbeat）；
//     这个浏览器的编号、音量与静音和旧版记在同一处（localStorage 同一个键），新旧版在同一台电脑上是同一台终端；
//   · 页面刚打开时已有的叫号不补念；只念之后新来的、不超过一分半钟的（CALL_SPEAK_WITHIN_MS）；静音期间的记着数、不补念；
//   · 三位以上的数字一位一位念（spokenText）；主播报终端开着这一页每半分钟报到一次。
// 旧版的 Announcer.tsx 不改（前端线不动旧版文件），所以这里另写一份同样的逻辑。
import { useEffect, useRef, useState } from 'react';
import type { ClockroomBoard } from '@shared/clockroom';
import { ANNOUNCER_STALE_MS, CALL_SPEAK_WITHIN_MS, spokenText } from '@shared/technician-admin';
import { api } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useSpeech } from '../../lib/speech';
import { uuid } from '../../lib/utils';
import { useTerminalState } from '../devices/terminal';

/** 与旧版播报条同一个键（clockroom/Announcer.tsx） */
const CLIENT_KEY = 'yuzu.clock.announcer.client';
const PREF_KEY = 'yuzu.clock.announcer.pref';

export interface AnnouncerPref {
  muted: boolean;
  /** 0–100 */
  volume: number;
}

const DEFAULT_PREF: AnnouncerPref = { muted: false, volume: 100 };

function readPref(): AnnouncerPref {
  try {
    const raw = JSON.parse(localStorage.getItem(PREF_KEY) ?? 'null') as Partial<AnnouncerPref> | null;
    const volume = Number(raw?.volume);
    return { muted: raw?.muted === true, volume: Number.isFinite(volume) ? Math.min(100, Math.max(0, Math.round(volume))) : DEFAULT_PREF.volume };
  } catch {
    return DEFAULT_PREF;
  }
}

function savePref(pref: AnnouncerPref) {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(pref));
  } catch {
    /* 存不下就只在这次打开时有效 */
  }
}

let memoryClientId: string | null = null;

/** 这个浏览器的编号（与旧版同一个记法；存不了就只在这次打开时有效） */
function announcerClientId(): string {
  try {
    const saved = localStorage.getItem(CLIENT_KEY);
    if (saved && /^[0-9A-Za-z-]{8,64}$/.test(saved)) return saved;
    const id = uuid();
    localStorage.setItem(CLIENT_KEY, id);
    return id;
  } catch {
    return (memoryClientId ??= uuid());
  }
}

/**
 * board 为 null（没有播报权限、还没取到）时不念、不报到。
 * onBoard：报到、接管、放下以后服务端回的看板交给页面写进缓存
 */
export function useScreenAnnouncer(board: ClockroomBoard | null, onBoard: (b: ClockroomBoard) => void) {
  const terminal = useTerminalState().terminal;
  const speech = useSpeech();
  const { speak } = speech;
  const [clientId] = useState(announcerClientId);
  const [pref, setPrefState] = useState(readPref);
  const [missed, setMissed] = useState(0);
  const prefRef = useRef(pref);
  prefRef.current = pref;

  const claim = board?.announcer ?? null;
  const mine = claim?.clientId === clientId;
  const label = terminal ? `终端 ${terminal}` : `浏览器 ${clientId.slice(0, 4).toUpperCase()}`;
  const serverNow = board ? new Date(board.serverTime).getTime() : 0;
  const awayMinutes = claim && !mine ? Math.floor((serverNow - new Date(claim.seenAt).getTime()) / 60_000) : 0;
  const stale = !!claim && !mine && serverNow - new Date(claim.seenAt).getTime() > ANNOUNCER_STALE_MS;

  const setPref = (next: AnnouncerPref) => {
    setPrefState(next);
    savePref(next);
  };

  // 新来的叫号：只有主播报终端念。cursor 是已经处理到哪一条；页面刚打开时已有的不补念
  const cursor = useRef<number | null>(null);
  useEffect(() => {
    if (!board) return;
    const latest = board.calls.at(-1)?.id ?? 0;
    if (cursor.current === null) {
      cursor.current = latest;
      return;
    }
    const seen = cursor.current;
    if (latest <= seen) return;
    cursor.current = latest;
    if (!mine) return;
    const now = new Date(board.serverTime).getTime();
    const due = board.calls.filter((c) => c.id > seen && now - new Date(c.at).getTime() <= CALL_SPEAK_WITHIN_MS);
    if (due.length === 0) return;
    if (prefRef.current.muted) {
      setMissed((n) => n + due.length);
      return;
    }
    for (const c of due) speak(spokenText(c.text), prefRef.current.volume / 100);
  }, [board, mine, speak]);

  // 主播报终端开着这一页每半分钟报到一次：别的终端据此知道它还在不在
  const onBoardRef = useRef(onBoard);
  onBoardRef.current = onBoard;
  useLivePoll(
    async (isLive) => {
      if (!mine) return;
      try {
        const next = await api.post<ClockroomBoard>('/api/clockroom/announcer', { action: 'heartbeat', clientId, label });
        if (isLive()) onBoardRef.current(next);
      } catch {
        /* 报到没发出去：下一轮再报 */
      }
    },
    [mine, clientId, label],
    { intervalMs: 30_000 },
  );

  /** 接管 / 放下：服务端回的看板；结果不确定由页面重新取一次看 */
  const send = (action: 'claim' | 'release') => {
    if (action === 'claim') speech.prime();
    else speech.stop();
    return api.post<ClockroomBoard>('/api/clockroom/announcer', { action, clientId, label });
  };

  return { clientId, label, claim, mine, stale, awayMinutes, pref, setPref, missed, setMissed, speech, send };
}

export type ScreenAnnouncer = ReturnType<typeof useScreenAnnouncer>;
