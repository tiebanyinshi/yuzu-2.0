// 输入即搜的防抖（WCP RD-03、RD-04：员工账号搜索、选主管 300 毫秒）：值停下来 ms 毫秒以后才变
import { useEffect, useState } from 'react';

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
