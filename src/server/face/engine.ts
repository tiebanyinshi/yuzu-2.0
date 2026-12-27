// 人脸 2.0 的模型（docs/FACE_V2.md 第 3 节；店主 2026-12-05：「平时不加载模型，第一次有人打卡才加载，闲一段时间再放掉」）：
//   · 在单独的子进程（worker.ts）里算，起、排队、超时、闲置停由 lib/worker-process.ts 管：第一次用到才加载，约 1 秒；
//   · 闲置 FACE_ENGINE_IDLE_MINUTES（默认 10 分钟）没人用就停，内存整份还给系统（加载着约 200 MB）；
//   · 算不成的（排队太长、模型文件缺了、起不来、超时、崩溃）一律回「不可用」——调用方照现在的规矩记「人脸待人工核对」，不挡打卡。
// 模拟模式（INTEGRATIONS_MOCK=true，只许开发、测试）不起子进程：按文件名或测试给的数据造结果（mockMeasure）。

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { workerCommand, WorkerError, WorkerProcess, type WorkerStatus } from '../lib/worker-process';
import type { TurnOption } from './image';
import type { FaceMeasure } from './math';
import { DET_MODEL, modelDir, REC_MODEL } from './model';
import type { WorkerReply, WorkerRequest } from './worker';

export type MeasureResult = WorkerReply | { ok: false; reason: 'unavailable'; message: string };

export interface FaceEngineStatus extends Omit<WorkerStatus, 'state'> {
  /** 比子进程多两样：missing 模型文件缺了、mock 模拟 */
  state: WorkerStatus['state'] | 'missing' | 'mock';
  idleMinutes: number;
}

export interface FaceEngine {
  /**
   * 算一张图：找脸、量质量与姿态；feature 为真时还算主脸的特征。hint 只在模拟模式里用（文件名）。
   * turn：横着存的画面怎么转正（image.ts 的 turnCandidates），不给就不转
   */
  measure(image: Buffer, opts: { feature: boolean; hint?: string; turn?: TurnOption }): Promise<MeasureResult>;
  /**
   * 先备好（docs/FACE_V2.md 第 11.6 节）：没起的起子进程加载模型，起着的闲置计时重来；不等加载完。
   * 饭堂终端看到有人走过来时叫一声，人站到跟前时模型已经好了
   */
  warm(): void;
  status(): FaceEngineStatus;
  stop(): Promise<void>;
}

const unavailable = (message: string): MeasureResult => ({ ok: false, reason: 'unavailable', message });

export function createLocalEngine(opts: { idleMinutes: number; dir?: string }): FaceEngine {
  const dir = opts.dir ?? modelDir();
  const worker = new WorkerProcess<WorkerRequest, WorkerReply>({
    label: '人脸模型',
    command: workerCommand(import.meta.url, 'face-worker.js'),
    args: [dir],
    // 模型在 WebAssembly 内存里，不占这个堆
    heapMb: 256,
    loadTimeoutMs: 30_000,
    runTimeoutMs: 15_000,
    idleMs: opts.idleMinutes * 60_000,
    // 换班时十几个人一起打卡也够；再多的记待人工核对
    queueMax: 24,
  });
  const missing = () => !existsSync(join(dir, DET_MODEL)) || !existsSync(join(dir, REC_MODEL));

  return {
    async measure(image, { feature, turn }) {
      if (missing()) return unavailable('人脸模型文件缺了');
      try {
        return await worker.run({ image, feature, turn });
      } catch (e) {
        if (e instanceof WorkerError) return unavailable(e.message);
        throw e;
      }
    },
    warm() {
      if (!missing()) worker.warm();
    },
    status() {
      const status = worker.status();
      return { ...status, state: missing() ? 'missing' : status.state, idleMinutes: opts.idleMinutes };
    },
    stop: () => worker.stop(),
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
export function mockMeasure(image: Buffer, hint: string | undefined, feature: boolean, turn?: TurnOption): MeasureResult {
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
