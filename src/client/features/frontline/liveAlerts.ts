/**
 * 右上角实时提醒（包房呼叫、对客按摩新单、钟房的接单超时与提前下钟）共用的两样：长轮询取清单；
 * 「关闭」只关这一台电脑上的这一条（记在本机，刷新也不再弹）。
 */
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { createLocalList } from '../../lib/localList';

const KEEP_DISMISSED = 300;
const RETRY_MS = 3_000;

/** 这一台电脑上关掉过的编号（只留最近 300 个） */
export function createDismissedList(key: string) {
  const { readAll, persist, useAll } = createLocalList<number>(key, (v): v is number => Number.isInteger(v));
  return {
    readAll,
    useAll,
    /** 关掉这一条；本机记不下返回 false */
    close: (id: number) => persist([...readAll().filter((x) => x !== id), id].slice(-KEEP_DISMISSED)),
  };
}

/** 长轮询一份清单：版本变了服务端才回来；断网、出错 3 秒后从头再连。还没取到第一次时为 null */
export function useLongPoll<T extends { version: string }>(url: string, waitSeconds: number, cache?: RequestCache): T | null {
  const [state, setState] = useState<T | null>(null);
  useEffect(() => {
    let alive = true;
    let since = '';
    void (async () => {
      while (alive) {
        try {
          const live = await api.get<T>(`${url}${since ? `?wait=1&since=${encodeURIComponent(since)}` : '?wait=0'}`, { timeoutMs: (waitSeconds + 15) * 1000, cache });
          if (!alive) return;
          since = live.version;
          setState(live);
        } catch {
          if (!alive) return;
          since = '';
          await new Promise((r) => setTimeout(r, RETRY_MS));
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [url, waitSeconds, cache]);
  return state;
}
