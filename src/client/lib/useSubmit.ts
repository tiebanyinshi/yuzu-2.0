import { useState } from 'react';
import { errorMessage, UncertainError } from './api';

/**
 * 一块里有好几行、好几个按钮，点哪个哪个转圈：busy 是正在办的那一个（行的编号、动作的名字），没有为 null；
 * error 是上一次没成的说明。submit(哪一个, run, onUncertain)：先置忙、清掉上一次的说明，跑完 run 以后不管成没成都解除。
 * run 抛错时默认把原因写进 error。onFail 另给一种说法：返回一句话就写进 error，自己弹提示的什么也不返回。
 * onUncertain 给「没收到结果」的收场（原请求已经记在本机，收起对话框、到页面上方核对）；不给就与别的出错一样处理。
 */
export function useKeyedSubmit<K extends string | number>(onFail: (error: unknown) => string | void = errorMessage) {
  const [busy, setBusy] = useState<K | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submit = async (which: K, run: () => Promise<void>, onUncertain?: () => void) => {
    setBusy(which);
    setError(null);
    try {
      await run();
    } catch (e) {
      if (onUncertain && e instanceof UncertainError) onUncertain();
      else setError(onFail(e) ?? null);
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, setError, submit };
}

/** 只有一个按钮的：busy 就是提交中（按钮转圈、不能再点），其余同上 */
export function useSubmit(onFail?: (error: unknown) => string | void) {
  const { busy, error, setError, submit } = useKeyedSubmit<'only'>(onFail);
  return { busy: busy !== null, error, setError, submit: (run: () => Promise<void>, onUncertain?: () => void) => submit('only', run, onUncertain) };
}
