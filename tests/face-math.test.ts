// 人脸 2.0（8.3.83，docs/FACE_V2.md 第 3、4 节）：不要数据库的部分——
//   · 纯计算：姿态（平面照片斜拿仿射坐标不变、真人转头会变）、相似变换、余弦、质量门槛、动作活体的判定；
//   · 模型文件按 models.sha256.json 核对；本机模型进程真的能起来：一张纯灰的图找不到脸、PNG 不认；
//   · 特征加密解密、模拟模式按文件名造结果。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import { afterAll, describe, expect, it } from 'vitest';
import { createLocalEngine, mockMeasure, modelDir } from '../src/server/face/engine';
import { cosine, judgeLiveness, poseOf, qualityIssues, randomActions, similarityTransform, type FaceMeasure, type LivenessFrame, type Point } from '../src/server/face/math';
import { decryptFeature, encryptFeature, faceKeyOf } from '../src/server/face/crypto';

/** 一张正脸的 5 个关键点（两眼、鼻尖、两嘴角），鼻尖横向偏移 dx（像素） */
const face = (dx = 0): Point[] => [
  { x: 100, y: 100 },
  { x: 160, y: 100 },
  { x: 130 + dx, y: 135 },
  { x: 108, y: 165 },
  { x: 152, y: 165 },
];
/** 把点做一次仿射变换（模拟平面照片斜着拿、远近不同） */
const affine = (pts: Point[], m: [number, number, number, number, number, number]) => pts.map((p) => ({ x: m[0] * p.x + m[1] * p.y + m[2], y: m[3] * p.x + m[4] * p.y + m[5] }));

const measure = (u: number, opts: Partial<FaceMeasure> & { feature?: number[] } = {}): FaceMeasure => ({
  width: 480,
  height: 640,
  faces: [{ box: { x: 120, y: 160, w: 240, h: 300 }, score: 0.95, landmarks: [] }],
  main: { sharpness: 120, brightness: 130, pose: { u, v: 0.55 } },
  ...opts,
});

describe('人脸 2.0 · 纯计算', () => {
  it('姿态：正脸 u≈0；鼻尖右移 u 变大；平面照片怎么斜拿 u 不变', () => {
    expect(poseOf(face()).u).toBeCloseTo(0, 5);
    expect(poseOf(face(12)).u).toBeCloseTo(0.2, 5);
    const flat = poseOf(face(12)).u;
    expect(poseOf(affine(face(12), [0.7, 0.1, 30, -0.05, 1.1, 10])).u).toBeCloseTo(flat, 5);
    expect(poseOf(affine(face(12), [1.3, -0.4, -50, 0.3, 0.6, 80])).u).toBeCloseTo(flat, 5);
    // 镜像：u 反号
    expect(poseOf(face(-12)).u).toBeCloseTo(-0.2, 5);
  });

  it('相似变换：把点准确映射回去；余弦相似度', () => {
    const src = face();
    const dst = src.map((p) => ({ x: 0.5 * p.x - 0.2 * p.y + 7, y: 0.2 * p.x + 0.5 * p.y - 3 }));
    const t = similarityTransform(src, dst);
    expect(t.a).toBeCloseTo(0.5, 6);
    expect(t.b).toBeCloseTo(0.2, 6);
    expect(t.tx).toBeCloseTo(7, 6);
    expect(t.ty).toBeCloseTo(-3, 6);
    expect(cosine([1, 0], [1, 0])).toBe(1);
    expect(cosine([1, 0], [0, 1])).toBe(0);
    expect(cosine([0, 0], [1, 0])).toBe(0);
  });

  it('质量：没脸、多张脸、太小、糊、暗、角度不对都报出来', () => {
    expect(qualityIssues(measure(0), 'front')).toEqual([]);
    expect(qualityIssues({ width: 480, height: 640, faces: [], main: null })).toEqual(['no_face']);
    const two = measure(0);
    two.faces = [...two.faces, ...two.faces];
    expect(qualityIssues(two)).toContain('many_faces');
    expect(qualityIssues(measure(0, { faces: [{ box: { x: 0, y: 0, w: 40, h: 50 }, score: 0.95, landmarks: [] }] }))).toContain('small');
    expect(qualityIssues(measure(0, { main: { sharpness: 3, brightness: 20, pose: { u: 0, v: 0.5 } } }))).toEqual(['blurry', 'dark']);
    expect(qualityIssues(measure(0.3), 'front')).toEqual(['pose']);
    expect(qualityIssues(measure(0.02), 'turn')).toEqual(['pose']);
    expect(qualityIssues(measure(-0.2), 'turn')).toEqual([]);
  });

  it('动作活体：按动作方向转够了才过；平面照片（不转）、换人、画面跳、帧不全都不过', () => {
    const run = (actions: ('left' | 'right')[], turn: (i: number) => number, opts: { end?: number[]; jumpX?: number } = {}) => {
      const frames: LivenessFrame[] = [{ step: 'start', measure: measure(0, { feature: [1, 0] }) }];
      actions.forEach((_, i) => frames.push({ step: i, measure: measure(turn(i)) }));
      const end = measure(0, { feature: opts.end ?? [1, 0] });
      if (opts.jumpX !== undefined) end.faces = [{ ...end.faces[0]!, box: { ...end.faces[0]!.box, x: opts.jumpX } }];
      frames.push({ step: 'end', measure: end });
      return judgeLiveness(actions, frames);
    };
    expect(run(['left', 'right'], (i) => (i === 0 ? 0.2 : -0.2))).toMatchObject({ ok: true });
    // 方向反了
    expect(run(['left', 'right'], (i) => (i === 0 ? -0.2 : 0.2))).toMatchObject({ ok: false, failure: 'action' });
    // 平面照片：仿射坐标几乎不变
    expect(run(['left', 'right'], () => 0.03)).toMatchObject({ ok: false, failure: 'action' });
    expect(run(['left', 'right'], (i) => (i === 0 ? 0.2 : -0.2), { end: [0, 1] })).toMatchObject({ ok: false, failure: 'identity' });
    expect(run(['left', 'right'], (i) => (i === 0 ? 0.2 : -0.2), { jumpX: 600 })).toMatchObject({ ok: false, failure: 'jump' });
    expect(judgeLiveness(['left'], [{ step: 'start', measure: measure(0) }])).toMatchObject({ ok: false, failure: 'frames' });
    const noFace = { width: 1, height: 1, faces: [], main: null };
    expect(
      judgeLiveness(
        ['left'],
        [
          { step: 'start', measure: measure(0) },
          { step: 0, measure: noFace },
          { step: 'end', measure: measure(0) },
        ],
      ),
    ).toMatchObject({ ok: false, failure: 'face' });
  });

  it('随机动作：2–3 个、左右交替', () => {
    for (let i = 0; i < 50; i++) {
      const a = randomActions();
      expect(a.length).toBeGreaterThanOrEqual(2);
      expect(a.length).toBeLessThanOrEqual(3);
      for (let k = 1; k < a.length; k++) expect(a[k]).not.toBe(a[k - 1]);
    }
  });

  it('特征加密：解得回来；换了密钥解不开；没配密钥（不模拟）为空', () => {
    const key = faceKeyOf({ faceDataKey: 'x'.repeat(40), integrations: { mock: false, liveConfigured: [] } })!;
    const f = Array.from({ length: 128 }, (_, i) => Math.sin(i));
    const enc = encryptFeature(key, f);
    const back = decryptFeature(key, enc);
    expect(back).toHaveLength(128);
    expect(back[5]).toBeCloseTo(f[5]!, 6);
    const other = faceKeyOf({ faceDataKey: 'y'.repeat(40), integrations: { mock: false, liveConfigured: [] } })!;
    expect(() => decryptFeature(other, enc)).toThrow();
    expect(faceKeyOf({ faceDataKey: null, integrations: { mock: false, liveConfigured: [] } })).toBeNull();
    expect(faceKeyOf({ faceDataKey: null, integrations: { mock: true, liveConfigured: [] } })).not.toBeNull();
  });

  it('模拟：按文件名造结果', () => {
    const m = (name: string) => mockMeasure(Buffer.from([0xff, 0xd8]), name, true);
    expect(m('正面.jpg')).toMatchObject({ ok: true, measure: { main: { pose: { u: 0 } } } });
    expect(m('稍向左.jpg')).toMatchObject({ ok: true, measure: { main: { pose: { u: 0.2 } } } });
    expect(m('noface.jpg')).toMatchObject({ ok: true, measure: { faces: [] } });
    const same = m('a.jpg');
    const other = m('mismatch.jpg');
    expect(same.ok && other.ok && cosine(same.measure.feature!, other.measure.feature!)).toBe(0);
  });
});

describe('人脸 2.0 · 本机模型', () => {
  const engine = createLocalEngine({ idleMinutes: 1 });
  afterAll(async () => engine.stop());

  it('模型文件与 models.sha256.json 一致', () => {
    const dir = modelDir();
    const { files } = JSON.parse(readFileSync(join(dir, 'models.sha256.json'), 'utf8')) as { files: { path: string; bytes: number; sha256: string }[] };
    expect(files).toHaveLength(2);
    for (const f of files) {
      const data = readFileSync(join(dir, f.path));
      expect([f.path, data.length]).toEqual([f.path, f.bytes]);
      expect(createHash('sha256').update(data).digest('hex')).toBe(f.sha256);
    }
  });

  it('用到才加载；纯灰的图找不到脸；不是 JPEG 的不认；闲置可以停掉', async () => {
    expect(engine.status().state).toBe('idle');
    const gray = Buffer.from(jpeg.encode({ width: 320, height: 240, data: new Uint8Array(320 * 240 * 4).fill(128) }, 80).data);
    const r = await engine.measure(gray, { feature: true });
    expect(r).toMatchObject({ ok: true, measure: { width: 320, height: 240, faces: [], main: null } });
    expect(engine.status()).toMatchObject({ state: 'ready', served: 1 });
    expect(engine.status().lastLoadMs).toBeGreaterThan(0);
    expect(await engine.measure(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]), { feature: false })).toMatchObject({ ok: false, reason: 'unsupported' });
    expect(await engine.measure(Buffer.from([0xff, 0xd8, 0xff, 0x00, 1, 2, 3]), { feature: false })).toMatchObject({ ok: false });
    await engine.stop();
    expect(engine.status().state).toBe('idle');
  }, 60_000);
});
