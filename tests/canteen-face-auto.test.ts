// 饭堂门口终端的自动刷脸（8.4.x，docs/FACE_V2.md 第 11.2 节）：什么时候抓帧（纯计算）、哪几张脸算「跟前」、
// 浏览器里找脸用的 WebAssembly 与 npm 包是不是同一份；站到跟前到抓帧要快（第 11.6 节，店主 2026-12-10「人需要站在前面等5秒钟」）。
// 秒级，不连数据库。

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CANTEEN_FACE, CANTEEN_FACE_AUTO } from '../src/shared/canteen-terminal';
import { DET_SIZE, detInputSize, frontFaces, mainFaceFirst, type FaceBox } from '../src/shared/face-detect';
import { autoResult, autoRetrying, autoSettle, autoStart, autoStep, primeKey, type AutoFrame, type AutoState } from '../src/client/features/canteen-terminal/face-auto';
import { detectSizes } from '../src/client/features/canteen-terminal/face-detector';
import { speedText } from '../src/client/features/canteen-terminal/FacePanel';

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
      [100, frame(far)],
      [200, frame(NEAR)],
      [200 + R.steadyMs / 2, frame(NEAR)],
      [200 + R.steadyMs, frame(NEAR)],
      [800 + R.steadyMs, frame(NEAR)],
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
    const seen = f.at + 3000;
    const stay = run(state, [
      [f.at + 500, frame(NEAR)],
      [seen, frame(NEAR)],
      // 找脸漏了几帧、低了一下头：不到 leaveMs 不算走开
      [seen + 200, frame()],
      [seen + R.leaveMs - 1, frame()],
      [seen + R.leaveMs + 200, frame(NEAR)],
      [seen + R.leaveMs + 2000, frame(NEAR)],
    ]);
    expect(stay.out.map((o) => o.hint)).toEqual(['done', 'done', 'done', 'done', 'done', 'done']);
    expect(stay.out.every((o) => o.fire === null)).toBe(true);
    expect(stay.state.subject?.id).toBe(f.id);

    // 走开够久：清掉；回来是新的一个人，站定了再抓
    const back = seen + R.leaveMs + 2000;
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
    const t2 = t1 + R.retryMs + 600;
    state = autoResult(again.state, f.id, 'miss', t2);
    expect(state.subject!.nextAt).toBeNull();
    const after = run(state, [[t2 + R.rearmMs - 100, frame(NEAR)]]);
    expect(after.out).toEqual([{ hint: 'done', fire: null }]);
  });

  it('出错（连不上、忙不过来）：这个人不再自动试', () => {
    const f = fired();
    const state = autoResult(f.state, f.id, 'error', f.at + 100);
    expect(state.subject!.nextAt).toBeNull();
    expect(run(state, [[f.at + 5000, frame(NEAR)]]).out).toEqual([{ hint: 'done', fire: null }]);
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
      [R.steadyMs * 1.5 + 5000, frame(NEAR)],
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
    const justNear = box(R.minFaceRatio * W * 1.05);
    const edge = box(R.minFaceRatio * W * 0.9);
    // 新来的：这么大算太远
    expect(autoStep(autoStart(), frame(edge), 0)).toMatchObject({ hint: 'far', fire: null, state: { subject: null } });
    // 刚好够近的人站定、认过了，稍微退了一点：还算他
    const r = run(autoStart(), [
      [0, frame(justNear)],
      [R.steadyMs, frame(justNear)],
    ]);
    expect(r.out[1]!.fire).toBe(1);
    const step = autoStep(autoResult(r.state, 1, 'recognized', R.steadyMs + 100), frame(edge), R.steadyMs + 300);
    expect(step.state.subject?.id).toBe(1);
    expect(step.hint).toBe('done');
  });

  // Codex 审查 #264（P1）：排队时上一位认完走开，下一位沿同一个位置顶上来——画面里一直有脸、中心没怎么挪。
  // 只看中心挪没挪会把下一位当成上一位：他怎么站都不认，画面底下还写着上一位的名字
  describe('排队的下一位顶上来：算新的一个人', () => {
    /** 上一位认完了（时刻 at 出的结果），之后每 200 毫秒一帧，脸宽依次是 widths（中心不动）；回每一帧的结果与最后的状态 */
    const handoff = (widths: number[], cx = 320) => {
      const f = fired();
      const at = f.at + 300;
      const state = autoResult(f.state, f.id, 'recognized', at);
      return {
        first: f.id,
        ...run(
          state,
          widths.map((w, i): [number, AutoFrame] => [at + 200 * (i + 1), frame(box(w, cx))]),
        ),
      };
    };

    it('上一位走开、露出后面小一号的脸，再走上前：中心没动也认（审查给的那组输入）', () => {
      const r = handoff([180, 140, 180, 200, 200, 200, 200]);
      const fires = r.out.map((o) => o.fire).filter((x) => x !== null);
      expect(fires).toHaveLength(1);
      expect(fires[0]).not.toBe(r.first);
      expect(r.out.at(-1)!.hint).toBe('busy');
      // 上一位那条结果不留给下一位：换人那一帧起就不是「done」了
      expect(r.out.slice(1).every((o) => o.hint !== 'done')).toBe(true);
    });

    it('一点一点换的（每一帧脸宽都只变一成）：出过结果以后脸「先小后大」也算换了人', () => {
      const r = handoff([180, 162, 146, 160, 176, 194, 200, 200, 200, 200]);
      const fires = r.out.map((o) => o.fire).filter((x) => x !== null);
      expect(fires).toHaveLength(1);
      expect(fires[0]).not.toBe(r.first);
    });

    it('旁边的人横着挪过来（一样大，中心挪了大半个脸宽）', () => {
      const f = fired();
      const at = f.at + 300;
      const state = autoResult(f.state, f.id, 'recognized', at);
      const beside = box(200, 320 + 200 * (R.switchMove + 0.1));
      const r = run(state, [
        [at + 200, frame(beside)],
        [at + 200 + R.steadyMs, frame(beside)],
      ]);
      expect(r.out[0]).toEqual({ hint: 'hold', fire: null });
      expect(r.out[1]!.fire).not.toBeNull();
      expect(r.out[1]!.fire).not.toBe(f.id);
    });

    it('换上来的人还不够近：上一位算走了，等他走近再认', () => {
      // 比「跟前」的门槛小一点、但比放宽的门槛大：不能沿用给上一位的放宽
      const farish = R.minFaceRatio * W * 0.9;
      const r = handoff([farish, farish, 200, 200, 200, 200]);
      expect(r.out[0]).toEqual({ hint: 'far', fire: null });
      expect(r.out[1]).toEqual({ hint: 'far', fire: null });
      const fires = r.out.map((o) => o.fire).filter((x) => x !== null);
      expect(fires).toHaveLength(1);
      expect(fires[0]).not.toBe(r.first);
    });

    it('同一个人站着的正常晃动（脸宽上下 5%、中心挪一成）：不算换人，不重复认', () => {
      const widths = Array.from({ length: 40 }, (_, i) => 200 * (1 + 0.05 * Math.sin(i * 1.7)));
      const f = fired();
      const at = f.at + 300;
      const state = autoResult(f.state, f.id, 'recognized', at);
      const r = run(
        state,
        widths.map((w, i): [number, AutoFrame] => [at + 200 * (i + 1), frame(box(w, 320 + 20 * Math.cos(i * 2.3)))]),
      );
      expect(r.out.every((o) => o.hint === 'done' && o.fire === null)).toBe(true);
      expect(r.state.subject?.id).toBe(f.id);
    });

    it('保底：看不出换没换人时，出过结果的人还在跟前，隔 rearmMs 悄悄再认一次（每次只认一次，不连着试）', () => {
      const f = fired();
      const at = f.at + 300;
      let state = autoResult(f.state, f.id, 'recognized', at);
      const before = run(state, [[at + R.rearmMs - 200, frame(NEAR)]]);
      expect(before.out).toEqual([{ hint: 'done', fire: null }]);
      const again = run(before.state, [[at + R.rearmMs, frame(NEAR)]]);
      expect(again.out).toEqual([{ hint: 'busy', fire: f.id }]);
      // 这回没认出来（其实换了一位没录脸的）：不马上再试，再隔 rearmMs
      const t2 = at + R.rearmMs + 500;
      state = autoResult(again.state, f.id, 'miss', t2);
      expect(state.subject!.nextAt).toBeNull();
      const wait = run(state, [
        [t2 + R.retryMs + 200, frame(NEAR)],
        [t2 + R.rearmMs - 200, frame(NEAR)],
        [t2 + R.rearmMs, frame(NEAR)],
      ]);
      expect(wait.out.map((o) => o.fire)).toEqual([null, null, f.id]);
    });
  });

  it('手动刷过了（autoSettle）：跟前这个人自动的不再认；没人时原样', () => {
    const first = autoStep(autoStart(), frame(NEAR), 0);
    const settled = autoSettle(first.state, 100);
    expect(run(settled, [[R.steadyMs + 1000, frame(NEAR)]]).out).toEqual([{ hint: 'done', fire: null }]);
    // 手动刷过的人也有保底：还站着的话隔 rearmMs 再认一次
    expect(run(settled, [[100 + R.rearmMs, frame(NEAR)]]).out).toEqual([{ hint: 'busy', fire: 1 }]);
    const empty = autoStart();
    expect(autoSettle(empty, 100)).toBe(empty);
  });
});

describe('分情况播报（店主 2026-12-07，FV22 改、FV25、FV26）', () => {
  /** 一步一步喂（open 是不是开饭时间），回每一步要念的与要不要抓 */
  function say(start: AutoState, steps: [at: number, f: AutoFrame, open: boolean][]) {
    let state = start;
    const out: { say: string | null; fire: number | null }[] = [];
    for (const [at, f, open] of steps) {
      const r = autoStep(state, f, at, true, open);
      state = r.state;
      out.push({ say: r.say, fire: r.fire });
    }
    return { state, out };
  }

  it('不在开饭时间：照样找脸、不抓；站定了念一次「现在不是开饭时间」，人不走不再念；走开换下一位再念', () => {
    const { out } = say(autoStart(), [
      [0, frame(NEAR), false],
      [R.steadyMs, frame(NEAR), false],
      [R.steadyMs + 3000, frame(NEAR), false],
      [R.steadyMs + 3000 + R.leaveMs, frame(), false],
      [R.steadyMs * 2 + 5000, frame(NEAR), false],
      [R.steadyMs * 3 + 5000, frame(NEAR), false],
    ]);
    expect(out).toEqual([
      { say: null, fire: null },
      { say: 'closed', fire: null },
      { say: null, fire: null },
      { say: null, fire: null },
      { say: null, fire: null },
      { say: 'closed', fire: null },
    ]);
  });

  it('不在开饭时间：路过的（一直在动）、太远的不念', () => {
    const steps: [number, AutoFrame, boolean][] = [0, 1, 2, 3, 4].map((i) => [i * 200, frame(box(200, 120 + i * 200 * (R.steadyMove + 0.1))), false]);
    expect(say(autoStart(), steps).out.every((o) => o.say === null)).toBe(true);
    const far = box(R.minFaceRatio * W - 10);
    expect(
      say(autoStart(), [
        [0, frame(far), false],
        [R.steadyMs * 3, frame(far), false],
      ]).out.every((o) => o.say === null),
    ).toBe(true);
  });

  it('站在跟前时开饭了：接着自动认', () => {
    const { out } = say(autoStart(), [
      [0, frame(NEAR), false],
      [R.steadyMs, frame(NEAR), false],
      [R.steadyMs + 200, frame(NEAR), true],
    ]);
    expect(out.map((o) => o.fire)).toEqual([null, null, 1]);
  });

  it('跟前站了两个人一会儿：开饭时间念一次「请一个一个来」，不在开饭时间念一次「现在不是开饭时间」；刚凑过来的不念', () => {
    const beside = box(180, 520);
    const open = say(autoStart(), [
      [0, frame(NEAR, beside), true],
      [R.steadyMs - 100, frame(NEAR, beside), true],
      [R.steadyMs, frame(NEAR, beside), true],
      [R.steadyMs + 2000, frame(NEAR, beside), true],
    ]);
    expect(open.out.map((o) => o.say)).toEqual([null, null, 'many', null]);
    const closed = say(autoStart(), [
      [0, frame(NEAR, beside), false],
      [R.steadyMs, frame(NEAR, beside), false],
      [R.steadyMs + 400, frame(NEAR), false],
      [R.steadyMs * 3, frame(NEAR), false],
    ]);
    expect(closed.out.map((o) => o.say)).toEqual([null, 'closed', null, null]);
  });

  it('没认出来以后还认不认（autoRetrying）：第一次没认出来还认（先提醒）；再没认出来、认出来、出错、换了人都不认了', () => {
    const f = fired();
    const miss1 = autoResult(f.state, f.id, 'miss', f.at + 500);
    expect(autoRetrying(miss1, f.id)).toBe(true);
    expect(autoRetrying(miss1, f.id + 1)).toBe(false);
    const again = run(miss1, [[f.at + 500 + R.retryMs, frame(NEAR)]]);
    expect(again.out[0]!.fire).toBe(f.id);
    expect(autoRetrying(autoResult(again.state, f.id, 'miss', f.at + 5000), f.id)).toBe(false);
    expect(autoRetrying(autoResult(f.state, f.id, 'recognized', f.at + 500), f.id)).toBe(false);
    expect(autoRetrying(autoResult(f.state, f.id, 'error', f.at + 500), f.id)).toBe(false);
  });
});

describe('站到跟前到抓帧要快（店主 2026-12-10「人需要站在前面等5秒钟」，第 11.6 节）', () => {
  // 原来：终端在 640×640 上找脸（慢的终端一次近 1 秒，再隔 1.5 倍才找下一次）、站定 0.4 秒、再隔 0.25 秒拍 3 帧，人要站好几秒。
  // 这几条把「时间预算」钉住：谁把找脸改回大画面、把站定或拍帧拉长，这里会红。
  it('一动不动站到跟前：按 detectMs 一次次找，站定 steadyMs 就抓；从看到到抓帧不超过 0.3 秒', () => {
    let state = autoStart();
    let firedAt: number | null = null;
    for (let at = 0; at <= 2000 && firedAt === null; at += R.detectMs) {
      const r = autoStep(state, frame(NEAR), at);
      state = r.state;
      if (r.fire !== null) firedAt = at;
    }
    expect(firedAt).not.toBeNull();
    expect(firedAt!).toBeLessThanOrEqual(300);
    expect(R.steadyMs + R.detectMs).toBeLessThanOrEqual(300);
    expect(R.idleDetectMs).toBeLessThanOrEqual(300);
    expect(R.retryMs).toBeLessThanOrEqual(600);
    // 交 2 帧（第一帧在站定时已经拍好），手动点的两帧隔 0.1 秒；服务端至少要 2 帧
    expect(CANTEEN_FACE.frames).toBe(2);
    expect((CANTEEN_FACE.frames - 1) * CANTEEN_FACE.intervalMs).toBeLessThanOrEqual(100);
  });

  it('还在往前走（中心不动、脸一步步变大）：不算站定、不抓；停下来站定了再抓', () => {
    const grow = 1 + R.steadyGrow + 0.05;
    expect(grow).toBeLessThan(R.sizeJump);
    const steps: [number, AutoFrame][] = [];
    for (let i = 0; i < 4; i++) steps.push([i * R.detectMs, frame(box(140 * grow ** i))]);
    const last = 140 * grow ** 3;
    steps.push([4 * R.detectMs, frame(box(last))], [3 * R.detectMs + R.steadyMs, frame(box(last))]);
    const { out } = run(autoStart(), steps);
    expect(out.map((o) => o.fire)).toEqual([null, null, null, null, null, 1]);
    expect(out.slice(0, 4).map((o) => o.hint)).toEqual(['hold', 'hold', 'hold', 'hold']);
  });

  it('站定时先拍好的第一帧（primeKey）：人没动过，抓帧那一刻还是同一个；一挪就换；出过结果、没人时没有', () => {
    expect(primeKey(autoStart())).toBeNull();
    const a = autoStep(autoStart(), frame(NEAR), 0);
    expect(a.hint).toBe('hold');
    const k = primeKey(a.state);
    expect(k).toBe('1:0');
    // 站着没动：还是那一个；站定了抓帧，那一刻也还是那一个（页面拿先拍好的当第一帧）
    const b = autoStep(a.state, frame(box(204, 322)), R.steadyMs / 2);
    expect(primeKey(b.state)).toBe(k);
    const c = autoStep(b.state, frame(NEAR), R.steadyMs);
    expect(c.fire).toBe(1);
    expect(primeKey(c.state)).toBe(k);
    // 挪了：换一个（页面重拍）
    const moved = autoStep(b.state, frame(box(200, 320 + 200 * (R.steadyMove + 0.1))), R.steadyMs);
    expect(moved.fire).toBeNull();
    expect(primeKey(moved.state)).toBe(`1:${R.steadyMs}`);
    // 认出来了：不再抓，没有；没认出来要再认的：从结果回来那一刻重新站定，换一个
    expect(primeKey(autoResult(c.state, 1, 'recognized', R.steadyMs + 400))).toBeNull();
    expect(primeKey(autoResult(c.state, 1, 'miss', R.steadyMs + 400))).toBe(`1:${R.steadyMs + 400}`);
    // 人走了：没有
    expect(primeKey(autoStep(c.state, frame(), R.steadyMs + R.leaveMs + 100).state)).toBeNull();
  });

  it('浏览器里找脸画多大：长边 256、补到 32 的倍数；模型不认小画面时退回 640×640；算的量不到原来的八分之一', () => {
    expect(detectSizes(640, 480, 'small')).toEqual({ draw: { width: 256, height: 192 }, input: { width: 256, height: 192 } });
    expect(detectSizes(1280, 720, 'small')).toEqual({ draw: { width: 256, height: 144 }, input: { width: 256, height: 160 } });
    expect(detectSizes(480, 640, 'small')).toEqual({ draw: { width: 192, height: 256 }, input: { width: 192, height: 256 } });
    // 摄像头画面比 256 还小：不放大
    expect(detectSizes(200, 150, 'small')).toEqual({ draw: { width: 200, height: 150 }, input: { width: 224, height: 160 } });
    expect(detectSizes(640, 480, 'full')).toEqual({ draw: { width: 640, height: 480 }, input: { width: DET_SIZE, height: DET_SIZE } });
    expect(detectSizes(1280, 720, 'full').draw).toEqual({ width: 640, height: 360 });
    for (const [w, h] of [
      [640, 480],
      [1280, 720],
      [1920, 1080],
      [480, 640],
    ] as const) {
      const { input } = detInputSize(w, h, 256);
      expect(input.width % 32, `${w}×${h}`).toBe(0);
      expect(input.height % 32, `${w}×${h}`).toBe(0);
      expect(input.width * input.height, `${w}×${h}`).toBeLessThanOrEqual((DET_SIZE * DET_SIZE) / 8);
    }
  });

  it('上一位用了多久（画面下面那行小字）', () => {
    expect(speedText({ standMs: 820, recognizeMs: 410, detectMs: 44.6 })).toBe('上一位 0.8 秒出结果（认人 0.4 秒 · 找脸每次 45 毫秒）');
    expect(speedText({ standMs: 95, recognizeMs: 60, detectMs: null })).toBe('上一位 0.10 秒出结果（认人 0.06 秒）');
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
