import { useRef } from 'react';

/**
 * 接连查了几次，只认最后一次：先刷的那张后回来，不盖掉后刷的（内测复盘，2027-01-01）。
 * 发请求前 `const mine = latest.take()`，回来以后 `if (!mine()) return`；换了客人、清了单、离开这一步时 `latest.drop()`，还在路上的都不认。
 */
export function useLatestOnly() {
  const no = useRef(0);
  return useRef({
    take() {
      const mine = ++no.current;
      return () => mine === no.current;
    },
    drop() {
      no.current += 1;
    },
  }).current;
}
