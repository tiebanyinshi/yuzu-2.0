// 重活放到单独的子进程里做（人脸模型、图纸转换）：主进程不卡；子进程撑爆内存、崩溃，也带不走主进程。
//   · WorkerProcess：一个常驻子进程的管家，用到才起、一次做一件、闲一段时间就停（内存整份还给系统）；
//   · serveWorker：那个子进程自己一侧的收发；
//   · workerCommand、workerEnv：跑哪个文件、带哪些环境变量。一次性的转换进程（floorplan/run.ts）只用这两样。
// 不用 worker_threads：线程和主进程同在一个进程里，内存撑爆时会一起没。

import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface WorkerCommand {
  file: string;
  execArgv: string[];
}

/** 打包后跑调用方（传 import.meta.url）同目录的 built；开发与测试没有打包，直接用 tsx 跑同目录的 worker.ts */
export function workerCommand(callerUrl: string, built: string): WorkerCommand {
  const dir = dirname(fileURLToPath(callerUrl));
  const file = join(dir, built);
  return existsSync(file) ? { file, execArgv: [] } : { file: join(dir, 'worker.ts'), execArgv: ['--import', 'tsx'] };
}

/** 子进程只拿到运行需要的环境变量（不带数据库地址、密钥） */
export function workerEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'TZ', 'NODE_ENV', 'SYSTEMROOT']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

/** 子进程发回来的：备好了、备不好、做完一件、这一件出错。一次只做一件，不用编号就对得上 */
type WorkerMessage = { ready: true } | { fatal: string } | { ok: true; value: unknown } | { ok: false; message: string };

// ───────────────────────── 主进程一侧 ─────────────────────────

export interface WorkerSpec {
  /** 写在出错提示里的叫法，如「人脸模型」 */
  label: string;
  command: WorkerCommand;
  args?: string[];
  /** 子进程的 JS 堆上限（MB）；WebAssembly 与 Buffer 的内存另算 */
  heapMb: number;
  loadTimeoutMs: number;
  /** 一件最多做多久：从开始做算起，不算排队 */
  runTimeoutMs: number;
  /** 手上没活多久就停掉 */
  idleMs: number;
  /** 最多几件排着（不算正在做的那一件）：再多的当场回绝，不让请求越堆越多 */
  queueMax: number;
  /** 前面有别的任务时，最多愿意等多久。首件冷启动由 loadTimeoutMs 管。 */
  queueTimeoutMs?: number;
}

/** 为什么没做成：排队满了、起不来、做太久、做到一半进程没了、被停掉、做的时候出错（进程还好好的） */
export type WorkerFailure = 'busy' | 'load' | 'timeout' | 'crashed' | 'stopped' | 'failed';

export class WorkerError extends Error {
  constructor(
    readonly why: WorkerFailure,
    message: string,
  ) {
    super(message);
  }
}

export interface WorkerStatus {
  /** idle 没起（用到再起）、loading 正在起、ready 起好了 */
  state: 'idle' | 'loading' | 'ready';
  /** 最近一次起好用了多少毫秒 */
  lastLoadMs: number | null;
  /** 这次起来以后做了几件 */
  served: number;
  lastError: string | null;
}

interface Job<Req, Res> {
  req: Req;
  resolve: (value: Res) => void;
  reject: (reason: unknown) => void;
  /** 主进程也可能很忙，真正派发前再检查一次，避免定时器来迟。 */
  deadline?: number;
  /** 离开队伍以后不再听取消 */
  detach: () => void;
}

/**
 * 先来先做。做到一半进程没了或做太久，只有那一件失败，排着的换个新进程接着做；起都起不来的，排着的一起失败（再起多半还是起不来）。
 * 停掉以后再有请求，照样会再起。
 */
export class WorkerProcess<Req, Res> {
  private child: ChildProcess | null = null;
  private running: Job<Req, Res> | null = null;
  private readonly waiting: Job<Req, Res>[] = [];
  /** 正在起、正在做、闲着，同一时刻只会是一样，共用一个计时 */
  private timer: NodeJS.Timeout | undefined;
  private readonly stats: WorkerStatus = { state: 'idle', lastLoadMs: null, served: 0, lastError: null };

  constructor(private readonly spec: WorkerSpec) {}

  /** 做一件。signal 只撤掉还在排队的；已经开始做的做完为止（做太久有 runTimeoutMs 管着） */
  run(req: Req, signal?: AbortSignal): Promise<Res> {
    return new Promise<Res>((resolve, reject) => {
      signal?.throwIfAborted();
      if (this.waiting.length >= this.spec.queueMax) this.dropExpired();
      if (this.waiting.length >= this.spec.queueMax) throw new WorkerError('busy', `${this.spec.label}排队的太多`);
      const wait = this.running || this.waiting.length ? this.spec.queueTimeoutMs : undefined;
      let timer: NodeJS.Timeout | undefined;
      const remove = (reason: unknown) => {
        const i = this.waiting.indexOf(job);
        if (i < 0) return;
        this.waiting.splice(i, 1);
        job.detach();
        this.hold();
        reject(reason);
      };
      const cancel = () => remove(signal!.reason);
      const job: Job<Req, Res> = {
        req,
        resolve,
        reject,
        detach: () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', cancel);
        },
      };
      if (wait !== undefined) {
        job.deadline = performance.now() + wait;
        timer = setTimeout(() => remove(this.waitExpired()), wait).unref();
      }
      signal?.addEventListener('abort', cancel, { once: true });
      this.waiting.push(job);
      this.advance();
    });
  }

  /** 先备好：没起的起，起着没活的闲置计时重来；不等起好 */
  warm(): void {
    this.advance();
  }

  status(): WorkerStatus {
    return { ...this.stats };
  }

  /** 停掉子进程，等它真的没了；正在做的、排着的都失败 */
  async stop(): Promise<void> {
    const dropped = [...(this.running ? [this.running] : []), ...this.takeWaiting()];
    const gone = this.discard();
    for (const job of dropped) job.reject(new WorkerError('stopped', `${this.spec.label}进程停了`));
    await gone;
  }

  private waitExpired() {
    return new WorkerError('busy', this.spec.label + '排队超时');
  }

  /** 计时器可能迟于新请求触发。冷启动的第一件没有排队时限，照样检查它后面的任务。 */
  private dropExpired(): void {
    if (this.spec.queueTimeoutMs === undefined || !this.waiting.length) return;
    const now = performance.now();
    for (let i = this.waiting.length - 1; i >= 0; i--) {
      const job = this.waiting[i]!;
      if (job.deadline === undefined || job.deadline > now) continue;
      this.waiting.splice(i, 1);
      job.detach();
      job.reject(this.waitExpired());
    }
  }

  /** 没起的起；起好了、手上没活的做下一件，没有下一件就开始算闲置 */
  private advance(): void {
    if (!this.child) this.start();
    else if (this.stats.state === 'ready' && !this.running) {
      this.dropExpired();
      const job = this.waiting.shift();
      if (job) this.begin(job);
      else this.after(this.spec.idleMs, () => void this.discard());
    }
    this.hold();
  }

  private begin(job: Job<Req, Res>): void {
    job.detach();
    this.running = job;
    this.after(this.spec.runTimeoutMs, () => this.fail('timeout', '处理超时'));
    try {
      this.child!.send(job.req as object);
    } catch (error) {
      // 过不了进程的内容（如带函数的对象）是调用方写错了：这一件失败，进程没事
      this.finish((j) => j.reject(error));
    }
  }

  private finish(settle: (job: Job<Req, Res>) => void): void {
    const job = this.running!;
    this.running = null;
    this.stats.served++;
    settle(job);
    this.advance();
  }

  private start(): void {
    const { command, args = [], heapMb, loadTimeoutMs } = this.spec;
    const startedAt = Date.now();
    const child = fork(command.file, args, {
      execArgv: [...command.execArgv, `--max-old-space-size=${heapMb}`],
      env: workerEnv(),
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    this.child = child;
    this.stats.state = 'loading';
    this.after(loadTimeoutMs, () => this.fail('load', '加载超时'));
    let stderr = '';
    child.stderr!.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-500);
    });
    // 已经换掉的那个进程再来什么都不管；没备好就没了算起不来，备好以后没了算崩溃
    const lost = (what: string) => {
      if (this.child === child) this.fail(this.stats.state === 'loading' ? 'load' : 'crashed', what);
    };
    child.on('error', (e) => lost(`进程出错：${e.message}`));
    // 等 close 不等 exit：exit 先到时，临死前写的出错内容、发的消息可能还没收完
    child.on('close', (code, signal) => lost(`进程退出了（${signal ?? code}）${stderr ? `：${stderr.trim().slice(-200)}` : ''}`));
    child.on('message', (msg: WorkerMessage) => {
      if (this.child !== child) return;
      if ('fatal' in msg) this.fail('load', `加载失败：${msg.fatal}`);
      else if ('ready' in msg) {
        Object.assign(this.stats, { state: 'ready', lastLoadMs: Date.now() - startedAt, served: 0 } satisfies Partial<WorkerStatus>);
        this.advance();
      } else this.finish((job) => (msg.ok ? job.resolve(msg.value as Res) : job.reject(new WorkerError('failed', msg.message))));
    });
  }

  /** 这个子进程用不了了：停掉，正在做的那一件失败，排着的换个新进程接着做；起不来的，排着的一起失败 */
  private fail(why: 'load' | 'timeout' | 'crashed', what: string): void {
    const error = new WorkerError(why, this.spec.label + what);
    this.stats.lastError = error.message;
    const lost = why === 'load' ? this.takeWaiting() : this.running ? [this.running] : [];
    void this.discard();
    for (const job of lost) job.reject(error);
    if (this.waiting.length) this.advance();
  }

  private takeWaiting(): Job<Req, Res>[] {
    const jobs = this.waiting.splice(0);
    for (const job of jobs) job.detach();
    return jobs;
  }

  /** 不要现在这个子进程了；等到它真的退出才算完 */
  private discard(): Promise<void> {
    const child = this.child;
    clearTimeout(this.timer);
    this.child = null;
    this.running = null;
    this.stats.state = 'idle';
    if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    child.ref();
    return new Promise((resolve) => {
      child.once('exit', () => resolve());
      child.kill('SIGKILL');
    });
  }

  private after(ms: number, then: () => void): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(then, ms).unref();
  }

  /** 有活时主进程才等着子进程：闲着的不拦命令行、用例退出（主进程一走，子进程跟着退，见 serveWorker） */
  private hold(): void {
    const child = this.child;
    if (!child) return;
    const how = this.running || this.waiting.length ? 'ref' : 'unref';
    child[how]();
    child.channel?.[how]();
    (child.stderr as Socket)[how]();
  }
}

// ───────────────────────── 子进程一侧 ─────────────────────────

/**
 * 子进程的入口文件调它：prepare 把要用的备好（加载模型等），交回「做一件」的函数。
 * 做的时候抛错只算那一件失败；主进程不在了（崩溃、正常退出）就跟着退。
 */
export function serveWorker<Req, Res>(prepare: () => Promise<(req: Req) => Res | Promise<Res>>): void {
  if (!process.send) throw new Error('这是应用起的子进程，不能单独运行');
  const send = (msg: WorkerMessage, then?: () => void) => process.send!(msg, undefined, undefined, then);
  const textOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);
  process.on('disconnect', () => process.exit(0));
  prepare().then(
    (handle) => {
      process.on('message', (req) => {
        Promise.resolve(req as Req)
          .then(handle)
          .then((value) => send({ ok: true, value }))
          .catch((e: unknown) => send({ ok: false, message: textOf(e) }));
      });
      send({ ready: true });
    },
    (e: unknown) => send({ fatal: textOf(e) }, () => process.exit(1)),
  );
}
