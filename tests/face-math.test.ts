// 人脸 2.0（8.3.85，docs/FACE_V2.md 第 3、4 节）：不要数据库的部分——
//   · 纯计算：姿态（平面照片斜拿仿射坐标不变、真人转头会变）、相似变换、余弦、质量门槛、动作活体的判定；
//   · 模型文件按 models.sha256.json 核对；本机模型进程真的能起来：一张纯灰的图找不到脸、PNG 不认；横着存的画面自己转正（第 10.7 节）；
//   · 特征加密解密、模拟模式按文件名造结果；
//   · 饭堂终端浏览器找脸用的「任意尺寸」模型（第 11.6 节）：在 640×640 上与原模型一样，在 256×192 的小画面上也找得到跟前的脸；模型进程用几个线程。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import * as ort from 'onnxruntime-web';
import { afterAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { DET_BROWSER_LONG, decodeDetections, detInput, detInputSize, DET_SIZE, mainFaceFirst, type DetInputSize, type RgbaImage } from '../src/shared/face-detect';
import { createLocalEngine, mockMeasure } from '../src/server/face/engine';
import { applyExifOrientation, decodeJpeg, readJpegOrientation, turnCandidates } from '../src/server/face/image';
import { DET_MODEL, DET_MODEL_ANYSIZE, modelDir, workerThreads } from '../src/server/face/model';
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

test('人脸 2.0 · 纯计算', async ({ step: checkStep }) => {
  await checkStep('姿态：正脸 u≈0；鼻尖右移 u 变大；平面照片怎么斜拿 u 不变', () => {
    expect(poseOf(face()).u).toBeCloseTo(0, 5);
    expect(poseOf(face(12)).u).toBeCloseTo(0.2, 5);
    const flat = poseOf(face(12)).u;
    expect(poseOf(affine(face(12), [0.7, 0.1, 30, -0.05, 1.1, 10])).u).toBeCloseTo(flat, 5);
    expect(poseOf(affine(face(12), [1.3, -0.4, -50, 0.3, 0.6, 80])).u).toBeCloseTo(flat, 5);
    // 镜像：u 反号
    expect(poseOf(face(-12)).u).toBeCloseTo(-0.2, 5);
  });
  await checkStep('相似变换：把点准确映射回去；余弦相似度', () => {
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
  await checkStep('质量：没脸、多张脸、太小、糊、暗、角度不对都报出来', () => {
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
  await checkStep('动作活体：按动作方向转够了才过；平面照片（不转）、换人、画面跳、帧不全都不过', () => {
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
  await checkStep('录入容错：远景路人过滤、动作局部丢帧、双侧镜像自适配、侧脸置信度', () => {
    // 远景小脸（宽不到主脸 0.75）不触发多人；并排差不多大的照旧触发
    const withPasserby = measure(0, {
      faces: [
        { box: { x: 120, y: 160, w: 240, h: 300 }, score: 0.95, landmarks: [] },
        { box: { x: 10, y: 20, w: 90, h: 110 }, score: 0.9, landmarks: [] },
      ],
    });
    expect(qualityIssues(withPasserby, 'front', { frontFaceRatio: 0.75 })).toEqual([]);
    const sideBySide = measure(0, {
      faces: [
        { box: { x: 60, y: 160, w: 200, h: 250 }, score: 0.95, landmarks: [] },
        { box: { x: 260, y: 160, w: 180, h: 230 }, score: 0.92, landmarks: [] },
      ],
    });
    expect(qualityIssues(sideBySide, 'front', { frontFaceRatio: 0.75 })).toContain('many_faces');
    // 侧脸分数 0.75（高于 0.72、低于正脸 0.8）：侧脸过，正脸不过
    const turnScore = measure(0.2, { faces: [{ box: { x: 120, y: 160, w: 240, h: 300 }, score: 0.75, landmarks: [] }] });
    expect(qualityIssues(turnScore, 'turn')).toEqual([]);
    expect(qualityIssues(measure(0, { faces: [{ box: { x: 120, y: 160, w: 240, h: 300 }, score: 0.75, landmarks: [] }] }), 'front')).toContain('low_score');

    const enrollOpts = { allowMirror: true, frontFaceRatio: 0.75, allowPartialActionDrop: true };
    const noFace: FaceMeasure = { width: 480, height: 640, faces: [], main: null };
    // 局部丢帧（转头最开那一帧漏检）＋ 远景路人：照样通过
    expect(
      judgeLiveness(
        ['left', 'right'],
        [
          { step: 'start', measure: withPasserby },
          { step: 0, measure: measure(0.22) },
          { step: 0, measure: noFace },
          { step: 1, measure: measure(-0.22) },
          { step: 'end', measure: measure(0, { feature: [1, 0] }) },
        ],
        enrollOpts,
      ),
    ).toMatchObject({ ok: true, mirrored: false });
    // 某一步全部丢脸：拒绝并标明 action_no_face
    expect(
      judgeLiveness(
        ['left', 'right'],
        [
          { step: 'start', measure: measure(0) },
          { step: 0, measure: noFace },
          { step: 1, measure: measure(-0.22) },
          { step: 'end', measure: measure(0) },
        ],
        enrollOpts,
      ),
    ).toMatchObject({ ok: false, failure: 'face', reason: 'action_no_face' });
    // 双侧整体镜像（部分安卓机忽略 selfieMirror=false）：通过并标 mirrored=true；只转一边或平面照片照旧拦下
    expect(
      judgeLiveness(
        ['left', 'right'],
        [
          { step: 'start', measure: measure(0, { feature: [1, 0] }) },
          { step: 0, measure: measure(-0.22) },
          { step: 1, measure: measure(0.22) },
          { step: 'end', measure: measure(0, { feature: [1, 0] }) },
        ],
        enrollOpts,
      ),
    ).toMatchObject({ ok: true, mirrored: true });
    expect(
      judgeLiveness(
        ['left', 'right'],
        [
          { step: 'start', measure: measure(0) },
          { step: 0, measure: measure(-0.22) },
          { step: 1, measure: measure(-0.22) },
          { step: 'end', measure: measure(0) },
        ],
        enrollOpts,
      ),
    ).toMatchObject({ ok: false, failure: 'action' });
    expect(
      judgeLiveness(
        ['left', 'right'],
        [
          { step: 'start', measure: measure(0) },
          { step: 0, measure: measure(-0.04) },
          { step: 1, measure: measure(0.04) },
          { step: 'end', measure: measure(0) },
        ],
        enrollOpts,
      ),
    ).toMatchObject({ ok: false, failure: 'action' });
  });
  await checkStep('EXIF 方向自动旋正：readJpegOrientation 与 decodeJpeg 旋正 90°/270° 横图', () => {
    /** 给标准 JPEG 的 SOI（FF D8）后面插入一个带 Orientation 的 APP1 EXIF 段（小端 II） */
    const withExifOrientation = (raw: Uint8Array, orientation: number): Uint8Array => {
      const app1 = new Uint8Array([
        0xff,
        0xe1,
        0x00,
        0x22, // APP1, length=34 (含长度2字节 + Exif\0\0 6字节 + TIFF 26字节)
        0x45,
        0x78,
        0x69,
        0x66,
        0x00,
        0x00, // "Exif\0\0"
        0x49,
        0x49,
        0x2a,
        0x00,
        0x08,
        0x00,
        0x00,
        0x00, // II, 42, IFD0 offset=8
        0x01,
        0x00, // 1 entry
        0x12,
        0x01,
        0x03,
        0x00,
        0x01,
        0x00,
        0x00,
        0x00,
        orientation & 0xff,
        0x00,
        0x00,
        0x00, // tag 0x0112 SHORT count=1 value=orientation
        0x00,
        0x00,
        0x00,
        0x00, // next IFD = 0
      ]);
      const out = new Uint8Array(raw.length + app1.length);
      out.set(raw.subarray(0, 2), 0);
      out.set(app1, 2);
      out.set(raw.subarray(2), 2 + app1.length);
      return out;
    };
    // 造一张 8×4 的测试图：左上角 2×2 涂红，其余黑；旋转 90° CW（orientation=6）后应变成 4×8 且红块移到右上角
    const rawRgba = new Uint8Array(8 * 4 * 4);
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 8; x++) {
        const i = (y * 8 + x) * 4;
        const red = x < 2 && y < 2;
        rawRgba[i] = red ? 255 : 0;
        rawRgba[i + 3] = 255;
      }
    }
    const baseJpeg = new Uint8Array(jpeg.encode({ width: 8, height: 4, data: rawRgba }, 100).data);
    expect(readJpegOrientation(baseJpeg)).toBe(1);
    const rot6Jpeg = withExifOrientation(baseJpeg, 6);
    expect(readJpegOrientation(rot6Jpeg)).toBe(6);
    const dec6 = decodeJpeg(rot6Jpeg);
    expect([dec6.width, dec6.height]).toEqual([4, 8]);
    // 90° CW：原左上 (0,0) → 新右上 (3,0)
    expect(dec6.data[3 * 4]).toBeGreaterThan(200);
    expect(dec6.data[0]).toBeLessThan(40);
    // 270° CW（orientation=8）：原左上 (0,0) → 新左下 (0,7)
    const rot8Jpeg = withExifOrientation(baseJpeg, 8);
    expect(readJpegOrientation(rot8Jpeg)).toBe(8);
    const dec8 = decodeJpeg(rot8Jpeg);
    expect([dec8.width, dec8.height]).toEqual([4, 8]);
    expect(dec8.data[7 * 4 * 4]).toBeGreaterThan(200);
    expect(dec8.data[3 * 4]).toBeLessThan(40);
    // 方向 1 零拷贝返回原对象
    const plain = { width: 2, height: 2, data: new Uint8Array(16) };
    expect(applyExifOrientation(plain, 1)).toBe(plain);
  });
  await checkStep('横着存的画面要认哪几个方向：竖着的一律只认原样；横着的自己认时三个方向都认，定了方向以后只照那一个', () => {
    const portrait = { width: 480, height: 640 };
    const landscape = { width: 640, height: 480 };
    expect(turnCandidates(landscape, 'auto')).toEqual([null, 6, 8]);
    expect(turnCandidates(landscape, 6)).toEqual([6]);
    expect(turnCandidates(landscape, undefined)).toEqual([null]);
    for (const turn of ['auto', 6, 8, undefined] as const) expect(turnCandidates(portrait, turn)).toEqual([null]);
  });
  await checkStep('随机动作：2–3 个、左右交替', () => {
    for (let i = 0; i < 50; i++) {
      const a = randomActions();
      expect(a.length).toBeGreaterThanOrEqual(2);
      expect(a.length).toBeLessThanOrEqual(3);
      for (let k = 1; k < a.length; k++) expect(a[k]).not.toBe(a[k - 1]);
    }
  });
  await checkStep('特征加密：解得回来；换了密钥解不开；没配密钥（不模拟）为空', () => {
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
  await checkStep('模拟：按文件名造结果', () => {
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
    expect(files).toHaveLength(3);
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

  // 店主 2026-12-25：华为 Pura 70 Pro 在员工小程序上人脸录入一直「没看清正脸」（docs/FACE_V2.md 第 10.7 节）。
  // 前置摄像头横着存像素、靠方向标记转正的手机，照片经微信压缩丢了标记，服务端看到的就是横着的脸。照片出处见下一组
  it('横着存、方向标记丢了的画面：自己认出该往哪边转，转正以后找得到脸，另存一份正的；本来就正的不动', async () => {
    const src = jpeg.decode(readFileSync('tests/fixtures/face/grace-hopper.jpg'), { useTArray: true, formatAsRGBA: true });
    const scene = (W: number, H: number, side: number): RgbaImage => {
      const data = new Uint8Array(W * H * 4).fill(120);
      const x0 = Math.round((W - side) / 2);
      const y0 = Math.round((H - side) / 2);
      for (let y = 0; y < side; y++) {
        for (let x = 0; x < side; x++) {
          const s = (Math.floor((y * src.height) / side) * src.width + Math.floor((x * src.width) / side)) * 4;
          data.set(src.data.subarray(s, s + 4), ((y0 + y) * W + x0 + x) * 4);
        }
      }
      return { width: W, height: H, data };
    };
    const encode = (img: RgbaImage) => Buffer.from(jpeg.encode({ width: img.width, height: img.height, data: img.data as Uint8Array }, 80).data);
    const upright = scene(480, 640, 480);
    // 正着的画面按 stored 转过去存，要按 back 转回来
    for (const [stored, back] of [
      [6, 8],
      [8, 6],
    ] as const) {
      const sideways = encode(applyExifOrientation(upright, stored));
      expect(await engine.measure(sideways, { feature: false }), `存 ${stored}，不转`).toMatchObject({ ok: true, measure: { width: 640, height: 480, faces: [] } });
      const r = await engine.measure(sideways, { feature: true, turn: 'auto' });
      expect(r, `存 ${stored}，自己认`).toMatchObject({ ok: true, measure: { width: 480, height: 640, turned: back } });
      if (!r.ok) continue;
      expect(r.measure.faces).toHaveLength(1);
      expect(qualityIssues(r.measure, 'front')).toEqual([]);
      expect(r.measure.feature).toHaveLength(128);
      // 另存的那一份是竖的、不用再转就认得出，与转正时算的是同一个人
      const again = await engine.measure(Buffer.from(r.measure.upright!), { feature: true });
      expect(again).toMatchObject({ ok: true, measure: { width: 480, height: 640 } });
      expect(again.ok && cosine(again.measure.feature!, r.measure.feature!)).toBeGreaterThan(0.95);
    }
    // 本来就正的：竖的、横的（平板横着拿）都不动
    for (const img of [upright, scene(640, 480, 480)]) {
      const r = await engine.measure(encode(img), { feature: false, turn: 'auto' });
      expect(r).toMatchObject({ ok: true, measure: { width: img.width, height: img.height } });
      if (!r.ok) continue;
      expect(r.measure.faces).toHaveLength(1);
      expect([r.measure.turned, r.measure.upright]).toEqual([undefined, undefined]);
    }
  }, 60_000);
});

describe('人脸 2.0 · 饭堂终端浏览器找脸用的「任意尺寸」模型（8.4.x，docs/FACE_V2.md 第 11.6 节）', () => {
  // 店主 2026-12-10「人需要站在前面等5秒钟」：终端原来在 640×640 上找脸，慢的终端一次近 1 秒。改用同一个模型的「任意尺寸」那一份，
  // 在 256×192 的小画面上找（少算九成）。这里核对：那一份权重没动（640×640 上结果一样），小画面上跟前的脸照样找得到、框得准。
  // 用的照片：Grace Hopper（美国海军 1984 年拍摄，公有领域），取自 OpenCV 测试数据 opencv_extra 的 testdata/dnn/grace_hopper_227.png，转成 JPEG。
  const FULL: DetInputSize = { width: DET_SIZE, height: DET_SIZE };
  const load = (file: string) => ort.InferenceSession.create(readFileSync(join(modelDir(), file)));
  const infer = (s: ort.InferenceSession, tensor: Float32Array, size: DetInputSize) => s.run({ [s.inputNames[0]!]: new ort.Tensor('float32', tensor, [1, 3, size.height, size.width]) });
  /** 640×480 的画面，灰底，正中放一张 side×side 的人像（脸宽约占人像的三分之一） */
  function frameWithFace(side: number): RgbaImage {
    const src = jpeg.decode(readFileSync('tests/fixtures/face/grace-hopper.jpg'), { useTArray: true, formatAsRGBA: true });
    const W = 640;
    const H = 480;
    const data = new Uint8Array(W * H * 4).fill(96);
    const x0 = Math.round((W - side) / 2);
    const y0 = Math.round((H - side) / 2);
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const s = (Math.floor((y * src.height) / side) * src.width + Math.floor((x * src.width) / side)) * 4;
        const d = ((y0 + y) * W + x0 + x) * 4;
        data[d] = src.data[s]!;
        data[d + 1] = src.data[s + 1]!;
        data[d + 2] = src.data[s + 2]!;
      }
    }
    return { width: W, height: H, data };
  }

  it('在 640×640 上与原模型结果一样（只改了形状声明）', async () => {
    ort.env.wasm.numThreads = 1;
    const [fixed, any] = await Promise.all([load(DET_MODEL), load(DET_MODEL_ANYSIZE)]);
    const input = detInput(frameWithFace(400)).tensor;
    const [a, b] = await Promise.all([infer(fixed, input, FULL), infer(any, input, FULL)]);
    expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
    for (const name of Object.keys(a)) {
      const x = a[name]!.data as Float32Array;
      const y = b[name]!.data as Float32Array;
      expect(y.length, name).toBe(x.length);
      let diff = 0;
      for (let i = 0; i < x.length; i++) diff = Math.max(diff, Math.abs(x[i]! - y[i]!));
      expect(diff, name).toBeLessThan(1e-4);
    }
  }, 30_000);

  it('256×192 的小画面上：跟前的脸（脸宽占画面 16% 到三成）照样找得到，框与 640×640 上找的差不到脸宽的一成五', async () => {
    ort.env.wasm.numThreads = 1;
    const [fixed, any] = await Promise.all([load(DET_MODEL), load(DET_MODEL_ANYSIZE)]);
    const { input } = detInputSize(640, 480, DET_BROWSER_LONG);
    expect(input).toEqual({ width: 256, height: 192 });
    for (const side of [300, 400, 480]) {
      const img = frameWithFace(side);
      const big = detInput(img);
      const ref = mainFaceFirst(decodeDetections((await infer(fixed, big.tensor, FULL)) as never, big.scale))[0];
      expect(ref, `人像 ${side}`).toBeDefined();
      const small = detInput(img, input);
      const found = mainFaceFirst(decodeDetections((await infer(any, small.tensor, input)) as never, small.scale, undefined, input));
      expect(found, `人像 ${side}`).toHaveLength(1);
      const f = found[0]!.box;
      const r = ref!.box;
      expect(r.w / 640, `人像 ${side} 的脸宽占画面`).toBeGreaterThanOrEqual(side === 300 ? 0.15 : 0.2);
      expect(Math.abs(f.x + f.w / 2 - (r.x + r.w / 2)) / r.w, `人像 ${side} 中心横向`).toBeLessThan(0.15);
      expect(Math.abs(f.y + f.h / 2 - (r.y + r.h / 2)) / r.w, `人像 ${side} 中心纵向`).toBeLessThan(0.15);
      expect(Math.abs(f.w / r.w - 1), `人像 ${side} 脸宽`).toBeLessThan(0.15);
    }
  }, 30_000);

  it('模型进程用几个线程：有几个核用几个，最多 4 个', () => {
    expect([0, 1, 2, 3, 4, 8, 64, Number.NaN].map(workerThreads)).toEqual([1, 1, 2, 3, 4, 4, 4, 1]);
  });
});
