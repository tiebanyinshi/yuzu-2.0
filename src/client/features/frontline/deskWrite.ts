/** 没有操作编号的写操作（出品、播报、杯贴、沽清……）几页共用：正在提交的标记，和没收到结果时写给人看的原因 */
import { useRef, useState } from 'react';
import { errorMessage, UncertainError } from '../../lib/api';

/** 正在提交：busyRef 是同步的标记（连按两下时闭包里的 busy 可能还是旧的），busy 给页面画 */
export function useBusy() {
  const [busy, setState] = useState(false);
  const busyRef = useRef(false);
  const setBusy = (on: boolean) => {
    busyRef.current = on;
    setState(on);
  };
  return { busy, busyRef, setBusy };
}

/** 没做成（或没收到结果）的原因：服务器出错的不写内部的话 */
export const reasonOf = (e: unknown) => (e instanceof UncertainError ? (e.reason === 'server' ? '服务器出了点问题' : e.message) : errorMessage(e));
