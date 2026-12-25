// 人脸 2.0 的模型进程管家（docs/FACE_V2.md 第 3 节；店主 2026-12-05：「平时不加载模型，第一次有人打卡才加载，闲一段时间再放掉」）：
//   · 第一次要用时才起子进程（worker.ts）加载模型，约 1 秒；之后一张一张排队算；
//   · 闲置 FACE_ENGINE_IDLE_MINUTES（默认 10 分钟）没人用就停掉子进程，内存整份还给系统（加载着约 200 MB）；
//   · 子进程崩溃、超时就停掉，下一次再起；排队太长、模型文件缺了、起不来，一律回「不可用」——调用方照现在的规矩记「人脸待人工核对」，不挡打卡。
// 模拟模式（INTEGRATIONS_MOCK=true，只许开发、测试）不起子进程：按文件名或测试给的数据造结果（mockMeasure）。

import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { workerCommand, workerEnv } from '../lib/worker-process';
import type { FaceMeasure } from './math';
import { DET_MODEL, REC_MODEL, type WorkerReply, type WorkerRequest } from './worker';

export type MeasureResult = { ok: true; measure: FaceMeasure } | { ok: false; reason: 'unavailable' | 'unsupported' | 'decode'; message: string };

export interface FaceEngineStatus {
  /** idle 没加载（用到再起）、loading 正在加载、ready 加载着、missing 模型文件缺了、mock 模拟 */
  state: 'idle' | 'loading' | 'ready' | 'missing' | 'mock';
  /** 最近一次加载用了多少毫秒 */
  lastLoadMs: number | null;
  /** 这次加载以来算了几张 */
  served: number;
  lastError: string | null;
  idleMinutes: number;
}

export interface FaceEngine {
  /**
   * 算一张图：找脸、量质量与姿态；feature 为真时还算主脸的特征。hint 只在模拟模式里用（文件名）。
   * turn：横着存的画面怎么转正（worker.ts 的 turnCandidates），不给就不转
   */
  measure(image: Buffer, opts: { feature: boolean; hint?: string; turn?: WorkerRequest['turn'] }): Promise<MeasureResult>;
  /**
   * 先备好（8.4.x，docs/FACE_V2.md 第 11.6 节）：没起的起子进程加载模型，起着的闲置计时重来；不等加载完。
   * 饭堂终端看到有人走过来时叫一声，人站到跟前时模型已经好了
   */
  warm(): void;
  status(): FaceEngineStatus;
  stop(): Promise<void>;
}

const LOAD_TIMEOUT_MS = 30_000;
const RUN_TIMEOUT_MS = 15_000;
/** 排队上限：换班时十几个人一起打卡也够；再多的回「不可用」（记待人工核对），不让请求越堆越多 */
const QUEUE_MAX = 24;
/** 子进程的 JS 堆上限（MB）；模型在 WebAssembly 内存里另算 */
const WORKER_HEAP_MB = 256;

/** 模型目录：打包后是 dist/server/face-models，开发与测试是 src/server/face/models */
export function modelDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const built = join(here, 'face-models');
  return existsSync(built) ? built : join(here, 'models');
}

type Pending = { req: WorkerRequest; resolve: (r: MeasureResult) => void };

export function createLocalEngine(opts: { idleMinutes: number; dir?: string }): FaceEngine {
  const dir = opts.dir ?? modelDir();
  let child: ChildProcess | null = null;
  let ready: Promise<boolean> | null = null;
  let state: FaceEngineStatus['state'] = 'idle';
  let lastLoadMs: number | null = null;
  let served = 0;
  let lastError: string | null = null;
  let seq = 0;
  const queue: Pending[] = [];
  let running: (Pending & { timer: NodeJS.Timeout }) | null = null;
  let idleTimer: NodeJS.Timeout | null = null;

  const missing = () => !existsSync(join(dir, DET_MODEL)) || !existsSync(join(dir, REC_MODEL));

  function kill(reason: string | null) {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    const c = child;
    child = null;
    ready = null;
    state = 'idle';
    if (reason) lastError = reason;
    if (c && c.exitCode === null) c.kill('SIGKILL');
    // 正在算的与排着的一律回「不可用」
    const all = [...(running ? [running] : []), ...queue.splice(0)];
    if (running) clearTimeout(running.timer);
    running = null;
    for (const p of all) p.resolve({ ok: false, reason: 'unavailable', message: reason ?? '人脸模型进程停了' });
  }

  function armIdle() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => kill(null), opts.idleMinutes * 60_000);
    idleTimer.unref();
  }

  function start(): Promise<boolean> {
    if (ready) return ready;
    state = 'loading';
    const t0 = Date.now();
    const { file, execArgv } = workerCommand(import.meta.url, 'face-worker.js');
    const c = fork(file, [dir], {
      execArgv: [...execArgv, `--max-old-space-size=${WORKER_HEAP_MB}`],
      env: workerEnv(),
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    child = c;
    let stderr = '';
    c.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-500);
    });
    ready = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        kill('人脸模型加载超时');
        resolve(false);
      }, LOAD_TIMEOUT_MS);
      c.on('message', (msg: WorkerReply) => {
        if ('ready' in msg) {
          clearTimeout(timer);
          state = 'ready';
          lastLoadMs = Date.now() - t0;
          served = 0;
          resolve(true);
          return;
        }
        if ('fatal' in msg) {
          clearTimeout(timer);
          kill(`人脸模型加载失败：${msg.fatal.slice(0, 200)}`);
          resolve(false);
          return;
        }
        if (running && msg.id === running.req.id) {
          clearTimeout(running.timer);
          const p = running;
          running = null;
          served++;
          p.resolve(msg.ok ? { ok: true, measure: msg.measure } : { ok: false, reason: msg.error === 'internal' ? 'unavailable' : msg.error, message: msg.message });
          pump();
        }
      });
      c.on('exit', (code) => {
        clearTimeout(timer);
        if (child === c) kill(`人脸模型进程退出了（${code ?? '信号'}）${stderr ? `：${stderr.trim().slice(-200)}` : ''}`);
        resolve(false);
      });
      c.on('error', (e) => {
        clearTimeout(timer);
        if (child === c) kill(`人脸模型进程起不来：${e.message}`);
        resolve(false);
      });
    });
    return ready;
  }

  function pump() {
    if (running || !child || state !== 'ready') return;
    const next = queue.shift();
    if (!next) {
      armIdle();
      return;
    }
    if (idleTimer) clearTimeout(idleTimer);
    const timer = setTimeout(() => kill('人脸模型算一张图超时'), RUN_TIMEOUT_MS);
    running = { ...next, timer };
    child.send(next.req);
  }

  return {
    async measure(image, o) {
      if (missing()) {
        state = 'missing';
        return { ok: false, reason: 'unavailable', message: '人脸模型文件缺了' };
      }
      if (queue.length >= QUEUE_MAX) return { ok: false, reason: 'unavailable', message: '人脸比对排队的太多' };
      const result = new Promise<MeasureResult>((resolve) => queue.push({ req: { id: ++seq, image: new Uint8Array(image), feature: o.feature, ...(o.turn ? { turn: o.turn } : {}) }, resolve }));
      const ok = await start();
      if (ok) pump();
      return result;
    },
    warm() {
      if (missing()) return;
      void start().then((ok) => {
        // 没在算、没排着的：闲置计时从现在重来（在算的算完会自己重来）
        if (ok && !running && queue.length === 0) armIdle();
      });
    },
    status() {
      return { state: missing() ? 'missing' : state, lastLoadMs, served, lastError, idleMinutes: opts.idleMinutes };
    },
    async stop() {
      kill(null);
    },
  };
}

// ───────── 模拟（开发、测试） ─────────

/** 模拟的特征：本人是 [1, 0, …]，文件名里带 mismatch 的是 [0, 1, …]（相似度 0） */
const MOCK_FEATURE = (other: boolean) => Array.from({ length: 128 }, (_, i) => (i === (other ? 1 : 0) ? 1 : 0));

/**
 * 模拟的测量：
 *   · 图片字节是 JSON（{"mock": {...FaceMeasure 的一部分}}）时按它造（用例测活体、质量用）；带 turned 的是横着存的画面：
 *     没让转正就找不到脸，转正以后重新存的那一份是去掉 turned 的同一段 JSON；
 *   · 否则按文件名：带 noface 没脸、带 blurry 糊、带 mismatch 不是本人、带「左 / left」「右 / right」是向左 / 向右侧脸，其余是一张清楚的正脸
 */
export function mockMeasure(image: Buffer, hint: string | undefined, feature: boolean, turn?: WorkerRequest['turn']): MeasureResult {
  const text = image.subarray(0, 1).toString() === '{' ? image.toString('utf8') : null;
  if (text) {
    try {
      const m = (JSON.parse(text) as { mock: Partial<FaceMeasure> & { other?: boolean } }).mock;
      const { turned, ...rest } = m;
      if (turned && turn !== 'auto' && turn !== turned) return { ok: true, measure: { width: 640, height: 480, faces: [], main: null } };
      const out: FaceMeasure = { width: m.width ?? 480, height: m.height ?? 640, faces: m.faces ?? [], main: m.main ?? null };
      if (turned) Object.assign(out, { turned, upright: new Uint8Array(Buffer.from(JSON.stringify({ mock: rest }))) });
      if (feature && out.main) out.feature = m.feature ?? MOCK_FEATURE(!!m.other);
      return { ok: true, measure: out };
    } catch {
      return { ok: false, reason: 'decode', message: '模拟数据不是 JSON' };
    }
  }
  const name = hint ?? '';
  if (/noface/i.test(name)) return { ok: true, measure: { width: 480, height: 640, faces: [], main: null } };
  const pose = /left|左/i.test(name) ? 0.2 : /right|右/i.test(name) ? -0.2 : 0;
  const measure: FaceMeasure = {
    width: 480,
    height: 640,
    faces: [{ box: { x: 120, y: 160, w: 240, h: 300 }, score: 0.95, landmarks: [] }],
    main: { sharpness: /blurry/i.test(name) ? 5 : 120, brightness: 130, pose: { u: pose, v: 0.5 } },
  };
  if (feature) measure.feature = MOCK_FEATURE(/mismatch/i.test(name));
  return { ok: true, measure };
}

export function createMockEngine(): FaceEngine {
  let served = 0;
  return {
    async measure(image, o) {
      served++;
      return mockMeasure(image, o.hint, o.feature, o.turn);
    },
    warm() {},
    status: () => ({ state: 'mock', lastLoadMs: null, served, lastError: null, idleMinutes: 0 }),
    async stop() {},
  };
}
