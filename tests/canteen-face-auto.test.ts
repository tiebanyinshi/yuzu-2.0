// 饭堂门口终端的自动刷脸（8.4.x，docs/FACE_V2.md 第 11.2 节）：什么时候抓帧（纯计算）、哪几张脸算「跟前」、
// 浏览器里找脸用的 WebAssembly 与 npm 包是不是同一份。秒级，不连数据库。

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CANTEEN_FACE, CANTEEN_FACE_AUTO } from '../src/shared/canteen-terminal';
import { frontFaces, mainFaceFirst, type FaceBox } from '../src/shared/face-detect';
import { autoResult, autoSettle, autoStart, autoStep, type AutoFrame, type AutoState } from '../src/client/features/canteen-terminal/face-auto';

const W = 640;
const box = (w: number, cx = 320, cy = 240): FaceBox => ({ x: cx - w / 2, y: cy - w * 0.6, w, h: w * 1.2 });
const frame = (...boxes: FaceBox[]): AutoFrame => ({ width: W, height: 480, faces: boxes.map((b) => ({ box: b })) });
const NEAR = box(200);
const R = CANTEEN_FACE_AUTO;

/** 一步一步喂（每步一个时刻），回每一步的提示与要不要抓 */
function run(start: AutoState, steps: [at: number, f: AutoFrame, canFire?: boolean][]) {
  let state = start;
  const out: { hint: string; fire: number | null }[] = [];
  for (const [at, f, canFire] of steps) {
    const r = autoStep(state, f, at, canFire);
    state = r.state;
    out.push({ hint: r.hint, fire: r.fire });
  }
  return { state, out };
}
/** 站到跟前、站定、抓了一次（时刻 0 起），回这时的状态与那个人的编号 */
function fired(at = 0) {
  const r = run(autoStart(), [
    [at, frame(NEAR)],
    [at + R.steadyMs, frame(NEAR)],
  ]);
  expect(r.out[1]).toEqual({ hint: 'busy', fire: 1 });
  return { state: r.state, id: 1, at: at + R.steadyMs };
}

describe('哪几张脸算跟前（@shared/face-detect）', () => {
  it('主脸是最大的那张，排第一；只有一张、本来就在第一位时原样返回', () => {
    const small = { box: box(80), tag: 'small' };
    const big = { box: box(220), tag: 'big' };
    const mid = { box: box(150), tag: 'mid' };
    expect(mainFaceFirst([small, big, mid]).map((f) => f.tag)).toEqual(['big', 'small', 'mid']);
    const one = [small];
    expect(mainFaceFirst(one)).toBe(one);
    const sorted = [big, small];
    expect(mainFaceFirst(sorted)).toBe(sorted);
    expect(mainFaceFirst([])).toEqual([]);
  });
  it('后面排队的小脸（宽不到主脸的 sideFaceRatio）不算；并排差不多大的算', () => {
    const main = { box: box(200) };
    const behind = { box: box(200 * CANTEEN_FACE.sideFaceRatio - 1, 520) };
    const beside = { box: box(200 * CANTEEN_FACE.sideFaceRatio, 520) };
    expect(frontFaces([behind, main], CANTEEN_FACE.sideFaceRatio)).toEqual([main]);
    expect(frontFaces([behind, main, beside], CANTEEN_FACE.sideFaceRatio)).toEqual([main, beside]);
    expect(frontFaces([], CANTEEN_FACE.sideFaceRatio)).toEqual([]);
  });
});

describe('自动刷脸什么时候抓帧（face-auto）', () => {
  it('没人不抓；太远提示靠近；站到跟前要站定了才抓，一个人只抓一次', () => {
    const far = box(R.minFaceRatio * W - 4);
    const { out, state } = run(autoStart(), [
      [0, frame()],
      [200, frame(far)],
      [400, frame(NEAR)],
      [600, frame(NEAR)],
      [400 + R.steadyMs, frame(NEAR)],
      [1000 + R.steadyMs, frame(NEAR)],
    ]);
    expect(out).toEqual([
      { hint: 'none', fire: null },
      { hint: 'far', fire: null },
      { hint: 'hold', fire: null },
      { hint: 'hold', fire: null },
      { hint: 'busy', fire: 1 },
      { hint: 'busy', fire: null },
    ]);
    expect(state.subject).toMatchObject({ id: 1, tries: 1, waiting: true });
  });

  it('认出来以后人还站着：不再抓；走开一阵子再回来才算下一个人', () => {
    const f = fired();
    const state = autoResult(f.state, f.id, 'recognized', f.at + 300);
    // 最后一次看到他
    const seen = f.at + 9000;
    const stay = run(state, [
      [f.at + 500, frame(NEAR)],
      [seen, frame(NEAR)],
      // 找脸漏了几帧、低了一下头：不到 leaveMs 不算走开
      [seen + 200, frame()],
      [seen + R.leaveMs - 1, frame()],
      [seen + R.leaveMs + 200, frame(NEAR)],
      [seen + R.leaveMs + 9000, frame(NEAR)],
    ]);
    expect(stay.out.map((o) => o.hint)).toEqual(['done', 'done', 'done', 'done', 'done', 'done']);
    expect(stay.out.every((o) => o.fire === null)).toBe(true);
    expect(stay.state.subject?.id).toBe(f.id);

    // 走开够久：清掉；回来是新的一个人，站定了再抓
    const back = seen + R.leaveMs + 9000;
    const left = run(stay.state, [
      [back + 200, frame()],
      [back + R.leaveMs, frame()],
      [back + 5000, frame(NEAR)],
      [back + 5000 + R.steadyMs, frame(NEAR)],
    ]);
    expect(left.out).toEqual([
      { hint: 'done', fire: null },
      { hint: 'none', fire: null },
      { hint: 'hold', fire: null },
      { hint: 'busy', fire: 2 },
    ]);
  });

  it('没认出来：隔一会儿、重新站定了再试，只再试 retries 次；之后等他走开', () => {
    const f = fired();
    const t1 = f.at + 600;
    let state = autoResult(f.state, f.id, 'miss', t1);
    expect(state.subject).toMatchObject({ waiting: false, nextAt: t1 + R.retryMs });
    const again = run(state, [
      [t1 + R.retryMs - 100, frame(NEAR)],
      [t1 + R.retryMs, frame(NEAR)],
    ]);
    expect(again.out).toEqual([
      { hint: 'hold', fire: null },
      { hint: 'busy', fire: f.id },
    ]);
    expect(again.state.subject!.tries).toBe(1 + R.retries);
    state = autoResult(again.state, f.id, 'miss', t1 + R.retryMs + 600);
    expect(state.subject!.nextAt).toBeNull();
    const after = run(state, [[t1 + 60_000, frame(NEAR)]]);
    expect(after.out).toEqual([{ hint: 'done', fire: null }]);
  });

  it('出错（连不上、忙不过来）：这个人不再自动试', () => {
    const f = fired();
    const state = autoResult(f.state, f.id, 'error', f.at + 100);
    expect(state.subject!.nextAt).toBeNull();
    expect(run(state, [[f.at + 60_000, frame(NEAR)]]).out).toEqual([{ hint: 'done', fire: null }]);
  });

  it('上一笔还在认、出错后歇着（canFire 为假）：站定了也先不抓，能交了马上抓', () => {
    const { out } = run(autoStart(), [
      [0, frame(NEAR)],
      [R.steadyMs, frame(NEAR), false],
      [R.steadyMs + 200, frame(NEAR), false],
      [R.steadyMs + 400, frame(NEAR), true],
    ]);
    expect(out.map((o) => o.fire)).toEqual([null, null, null, 1]);
    expect(out[1]!.hint).toBe('hold');
  });

  it('还在动（挪了超过 steadyMove 个脸宽）：站定的计时重来', () => {
    const moved = box(200, 320 + 200 * (R.steadyMove + 0.1));
    const { out } = run(autoStart(), [
      [0, frame(NEAR)],
      [200, frame(moved)],
      [R.steadyMs, frame(moved)],
      [200 + R.steadyMs, frame(moved)],
    ]);
    expect(out.map((o) => o.fire)).toEqual([null, null, null, 1]);
  });

  it('换了下一个人（脸一下子挪了大半个身位）：算新的一个人；上一位晚到的结果不算在他头上', () => {
    const f = fired();
    const next = box(200, 320 + 200 * (R.switchMove + 0.2));
    const step = autoStep(f.state, frame(next), f.at + 200);
    expect(step.state.subject).toMatchObject({ id: 2, tries: 0, waiting: false });
    expect(step).toMatchObject({ hint: 'hold', fire: null });
    // 上一位的结果回来了：不动新来的这位
    expect(autoResult(step.state, f.id, 'recognized', f.at + 300)).toBe(step.state);
    const then = autoStep(step.state, frame(next), f.at + 200 + R.steadyMs);
    expect(then.fire).toBe(2);
  });

  it('跟前并排两张差不多大的脸：不抓、提示一个一个来；剩一个人以后重新站定再抓', () => {
    const beside = box(180, 520);
    const { out } = run(autoStart(), [
      [0, frame(NEAR)],
      [R.steadyMs, frame(NEAR, beside)],
      [R.steadyMs + 5000, frame(NEAR, beside)],
      [R.steadyMs + 5200, frame(NEAR)],
      [R.steadyMs * 2 + 5000, frame(NEAR)],
    ]);
    expect(out).toEqual([
      { hint: 'hold', fire: null },
      { hint: 'many', fire: null },
      { hint: 'many', fire: null },
      { hint: 'hold', fire: null },
      { hint: 'busy', fire: 1 },
    ]);
  });

  it('后面排队的小脸不挡跟前的人：照常抓', () => {
    const behind = box(90, 540, 200);
    const { out } = run(autoStart(), [
      [0, frame(behind, NEAR)],
      [R.steadyMs, frame(NEAR, behind)],
    ]);
    expect(out[1]).toEqual({ hint: 'busy', fire: 1 });
  });

  it('已经在跟前的人稍微退一点不算走开（门槛放宽两成）；新来的人要够近', () => {
    const edge = box(R.minFaceRatio * W * 0.85);
    // 新来的：这么大算太远
    expect(autoStep(autoStart(), frame(edge), 0)).toMatchObject({ hint: 'far', fire: null, state: { subject: null } });
    // 已经在跟前的：还算他
    const f = fired();
    const step = autoStep(autoResult(f.state, f.id, 'recognized', f.at), frame(edge), f.at + 200);
    expect(step.state.subject?.id).toBe(f.id);
    expect(step.hint).toBe('done');
  });

  it('手动刷过了（autoSettle）：跟前这个人自动的不再认；没人时原样', () => {
    const first = autoStep(autoStart(), frame(NEAR), 0);
    const settled = autoSettle(first.state);
    expect(run(settled, [[R.steadyMs + 1000, frame(NEAR)]]).out).toEqual([{ hint: 'done', fire: null }]);
    const empty = autoStart();
    expect(autoSettle(empty)).toBe(empty);
  });
});

describe('浏览器里找脸用的 WebAssembly', () => {
  // 工人线程（face-detect.worker.ts）的 JS 来自 npm 包 onnxruntime-web，WebAssembly 用本机 OCR 带的那一份
  // （public/concierge/ocr/name-runtime/）。两边不是同一个版本时模型加载不了、自动刷脸悄悄退回手动：升级其中一边的时候这里会红。
  it('与 npm 包 onnxruntime-web 里的是同一份文件', () => {
    const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
    for (const file of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
      expect(sha(`src/client/public/concierge/ocr/name-runtime/${file}`), file).toBe(sha(`node_modules/onnxruntime-web/dist/${file}`));
    }
  });
});
