// 人脸 2.0 采集（「先拍后压」纯原生 takePhoto）、本地内置语音包与交帧超时查回测试

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { LIVENESS_ACTION_PROMPTS as MAIN_PROMPTS, LIVENESS_CAPTURE as MAIN_CAPTURE } from '../../src/shared/oa-face';
import { clearToken, saveToken } from '../src/utils/api';
import {
  base64Bytes,
  captureScript,
  compressedWidthOf,
  FACE_FRAMES_TIMEOUT_MS,
  LIVENESS_ACTION_PROMPTS,
  LIVENESS_CAPTURE,
  runEnrollCapture,
  scriptPhrases,
  submitChallengeFrames,
} from '../src/utils/face-capture';
import { VOICE_ASSETS, voiceAssetFor } from '../src/utils/speech';
import { installFakeWx } from './fake-wx';

const SRC = fileURLToPath(new URL('../src', import.meta.url));

describe('人脸拍摄与脚本常量', () => {
  it('照抄的提示与抓帧参数和主线一模一样', () => {
    expect(LIVENESS_ACTION_PROMPTS).toEqual(MAIN_PROMPTS);
    expect(LIVENESS_CAPTURE).toEqual(MAIN_CAPTURE);
  });

  it('录入：正对 1.8 秒抓 start → 每个动作 1.3 秒后抓 3 帧（间隔 0.35 秒）→ 再正对 1.5 秒抓 end', () => {
    const s = captureScript('enroll', ['right', 'left']);
    expect(s).toEqual([
      { say: '请正对镜头', waitMs: 1800, grab: 'start' },
      { say: '请慢慢向右转头', waitMs: 1300, grab: 0 },
      { say: '', waitMs: 350, grab: 0 },
      { say: '', waitMs: 350, grab: 0 },
      { say: '请慢慢向左转头', waitMs: 1300, grab: 1 },
      { say: '', waitMs: 350, grab: 1 },
      { say: '', waitMs: 350, grab: 1 },
      { say: '请再正对镜头', waitMs: 1500, grab: 'end' },
    ]);
    expect(s.filter((x) => x.grab !== null)).toHaveLength(8);
  });

  it('刷脸打卡：不转头，正对 0.9 秒抓 start、0.5 秒后抓 end', () => {
    expect(captureScript('punch', [])).toEqual([
      { say: '请正对镜头', waitMs: 900, grab: 'start' },
      { say: '', waitMs: 500, grab: 'end' },
    ]);
  });

  it('提示句与本地语音包映射齐全，6 个 m4a 音频均存在且为合法 MP4/M4A 封装，去掉了 WechatSI 插件依赖', () => {
    expect(scriptPhrases('enroll', ['left', 'right'])).toEqual(['请正对镜头', '请慢慢向左转头', '请慢慢向右转头', '请再正对镜头', '录好了', '没录好，请再来一次']);
    expect(scriptPhrases('punch', [])).toEqual(['请正对镜头']);
    let totalBytes = 0;
    for (const [key, rel] of Object.entries(VOICE_ASSETS)) {
      expect(voiceAssetFor(key)).toBe(rel);
      const full = join(SRC, rel.replace(/^\//, ''));
      expect(existsSync(full), rel).toBe(true);
      const buf = readFileSync(full);
      expect(buf.subarray(4, 8).toString('ascii'), `${rel} ftyp`).toBe('ftyp');
      expect(statSync(full).size, `${rel} size`).toBeLessThan(40 * 1024);
      totalBytes += statSync(full).size;
    }
    expect(totalBytes).toBeLessThan(150 * 1024);
    expect(voiceAssetFor('请正对镜头')).toBe('/assets/voice/front.m4a');
    expect(voiceAssetFor('人脸录入成功，已提交人事审核')).toBe('/assets/voice/ok.m4a');
    expect(voiceAssetFor('人脸录入失败，请重新尝试')).toBe('/assets/voice/fail.m4a');
    const appJson = JSON.parse(readFileSync(join(SRC, 'app.json'), 'utf8')) as { plugins?: Record<string, unknown> };
    expect(appJson.plugins?.WechatSI).toBeUndefined();
  });

  it('长边压到 640，本来就小的不放大', () => {
    expect(compressedWidthOf(1080, 1440)).toBe(480);
    expect(compressedWidthOf(1920, 1080)).toBe(640);
    expect(compressedWidthOf(480, 640)).toBe(480);
    expect(compressedWidthOf(320, 240)).toBe(320);
  });

  it('base64 的字节数', () => {
    expect(base64Bytes('YWJj')).toBe(3);
    expect(base64Bytes('YWI=')).toBe(2);
    expect(base64Bytes('YQ==')).toBe(1);
  });
});

describe('纯原生 takePhoto「先拍后压」录入采集（零 VisionKit / 零离屏 Canvas）', () => {
  it('按 4 步脚本先拍完 8 张原图再逐帧压缩，支持单帧自动补拍、实时进度、清理临时文件且绝不调用 VisionKit', async () => {
    vi.useFakeTimers();
    try {
      installFakeWx();
      const wxObj = (globalThis as unknown as { wx: Record<string, unknown> }).wx;
      let vkCalls = 0;
      wxObj.createVKSession = () => {
        vkCalls += 1;
        return {};
      };

      const timeline: string[] = [];
      const unlinked: string[] = [];
      let shotSeq = 0;
      let failedOnce = false;

      wxObj.getImageInfo = (opts: { src: string; success?: (r: { width: number; height: number }) => void }) => {
        timeline.push(`info:${opts.src}`);
        opts.success?.({ width: 1080, height: 1440 });
      };
      wxObj.compressImage = (opts: { src: string; quality: number; compressedWidth: number; success?: (r: { tempFilePath: string }) => void }) => {
        expect(opts.compressedWidth).toBe(480);
        timeline.push(`compress:${opts.src}`);
        opts.success?.({ tempFilePath: `${opts.src}.cmp.jpg` });
      };
      wxObj.getFileSystemManager = () => ({
        readFileSync: (path: string) => {
          timeline.push(`read:${path}`);
          return 'YWJj';
        },
        unlinkSync: (path: string) => {
          unlinked.push(path);
        },
      });

      const fakeCamera = {
        takePhoto: (opts: { selfieMirror?: boolean; success?: (r: { tempImagePath: string }) => void; fail?: (e: { errMsg: string }) => void }) => {
          expect(opts.selfieMirror).toBe(false);
          // 模拟第 3 帧偶发拍照失败，验证自动补拍 1 次不中断整次录入
          if (shotSeq === 2 && !failedOnce) {
            failedOnce = true;
            timeline.push('shot-fail-retry');
            opts.fail?.({ errMsg: 'takePhoto:fail busy' });
            return;
          }
          shotSeq += 1;
          const p = `/tmp/raw_${shotSeq}.jpg`;
          timeline.push(`shot:${p}`);
          opts.success?.({ tempImagePath: p });
        },
      } as unknown as WechatMiniprogram.CameraContext;

      const voices: string[] = [];
      const guides: Array<{ stepIndex: number; direction: string }> = [];
      const encodingTexts: string[] = [];

      const task = runEnrollCapture(fakeCamera, ['left', 'right'], {
        alive: () => true,
        onGuide: (g) => guides.push({ stepIndex: g.stepIndex, direction: g.direction }),
        onVoice: (k) => voices.push(k),
        onEncoding: (t) => {
          if (t) encodingTexts.push(t);
        },
      });
      await vi.runAllTimersAsync();
      const res = await task;

      expect(vkCalls).toBe(0);
      expect(res.mode).toBe('timer');
      expect(res.frames.map((f) => f.step)).toEqual(['start', 0, 0, 0, 1, 1, 1, 'end']);
      expect(voices).toEqual(['front', 'left', 'right', 'back']);
      expect(guides).toEqual([
        { stepIndex: 0, direction: 'front' },
        { stepIndex: 1, direction: 'left' },
        { stepIndex: 2, direction: 'right' },
        { stepIndex: 3, direction: 'front' },
      ]);
      expect(encodingTexts[0]).toBe('正在压缩照片（1/8）…');
      expect(encodingTexts[encodingTexts.length - 1]).toBe('正在压缩照片（8/8）…');
      // 严格「先拍后压」：最后一次 takePhoto 必须早于第一次 compressImage
      const lastShotIdx = timeline.lastIndexOf('shot:/tmp/raw_8.jpg');
      const firstCompressIdx = timeline.indexOf('compress:/tmp/raw_1.jpg');
      expect(lastShotIdx).toBeGreaterThan(0);
      expect(firstCompressIdx).toBeGreaterThan(lastShotIdx);
      expect(timeline).toContain('shot-fail-retry');
      // 所有原始照片与压缩临时文件都被清理
      for (let i = 1; i <= 8; i += 1) {
        expect(unlinked).toContain(`/tmp/raw_${i}.jpg`);
        expect(unlinked).toContain(`/tmp/raw_${i}.jpg.cmp.jpg`);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('原生拍照回调彻底卡死时 8 秒超时兜底，不永久死锁在拍摄页', async () => {
    vi.useFakeTimers();
    try {
      installFakeWx();
      const hangingCamera = {
        takePhoto: () => {
          // 刻意不回调 success / fail，模拟原生接口无响应
        },
      } as unknown as WechatMiniprogram.CameraContext;

      const task = runEnrollCapture(hangingCamera, ['left', 'right'], {
        alive: () => true,
        onGuide: () => {},
        onVoice: () => {},
        onEncoding: () => {},
      });
      const caught = task.catch((e: unknown) => e);
      await vi.runAllTimersAsync();
      const err = (await caught) as { code?: string; message?: string };
      expect(err.code).toBe('CAMERA_CAPTURE');
      expect(err.message).toContain('超时');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('交帧接口（submitChallengeFrames）', () => {
  it('使用 30 秒超时、带 captureMode/device，并在弱网失败时按原 challengeId 幂等重试一次', async () => {
    const fake = installFakeWx();
    clearToken();
    saveToken('tok-face'.padEnd(40, 'x'), 9);
    fake.reply({ status: 0, fail: true }, { status: 200, data: { id: 'ch-1', faceResult: 'pass', liveness: 'pass', blocked: false, message: '录好了' } });
    const res = await submitChallengeFrames(
      'ch-1',
      [
        { step: 'start', data: 'abc' },
        { step: 'end', data: 'def' },
      ],
      {
        captureMode: 'timer',
        device: 'staffmp iPhone',
        retryDelayMs: 0,
      },
    );
    expect(res).toMatchObject({ id: 'ch-1', blocked: false });
    expect(fake.sent).toHaveLength(2);
    expect(fake.sent[0]!.timeout).toBe(FACE_FRAMES_TIMEOUT_MS);
    expect(fake.sent[0]!.url).toContain('/oa/face/challenge/ch-1/frames');
    expect(fake.sent[1]!.url).toContain('/oa/face/challenge/ch-1/frames');
    expect(fake.sent[0]!.data).toMatchObject({ captureMode: 'timer', device: 'staffmp iPhone' });
  });
});
