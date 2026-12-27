// tests/worker-process.test.ts 起的子进程：照吩咐回话、出错、不回、退出、把内存用完。启动参数带 broken 的备不好。
import { serveWorker } from '../../src/server/lib/worker-process';

export type Ask = { say: string } | { throws: string } | { hang: true } | { exits: number } | { eatMemory: true };
export interface Answer {
  said: string;
  pid: number;
  /** 这个进程做到第几件 */
  nth: number;
}

let nth = 0;
serveWorker<Ask, Answer>(async () => {
  if (process.argv[2] === 'broken') throw new Error('缺了要用的文件');
  return (ask) => {
    nth++;
    if ('say' in ask) return { said: ask.say, pid: process.pid, nth };
    if ('throws' in ask) throw new Error(ask.throws);
    if ('exits' in ask) {
      console.error('临走前的话');
      process.exit(ask.exits);
    }
    if ('eatMemory' in ask) for (const kept: number[][] = []; ; ) kept.push(Array.from({ length: 10_000 }, (_, i) => i / 3));
    return new Promise<never>(() => {});
  };
});
