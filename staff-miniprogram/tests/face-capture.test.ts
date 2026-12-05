// 人脸 2.0（员工小程序 1.13.0，src/utils/face-capture.ts）：拍摄脚本与网页一样（提示、时间、抓几帧），照抄的常量与主线一模一样，
// 帧压成长边 640、base64 的字节数。

import { describe, expect, it } from 'vitest';
import { LIVENESS_ACTION_PROMPTS as MAIN_PROMPTS, LIVENESS_CAPTURE as MAIN_CAPTURE } from '../../src/shared/oa-face';
import { base64Bytes, captureScript, compressedWidthOf, LIVENESS_ACTION_PROMPTS, LIVENESS_CAPTURE, scriptPhrases } from '../src/utils/face-capture';

describe('人脸拍摄', () => {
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
    // 8 帧，在门店系统收的 2–16 帧里
    expect(s.filter((x) => x.grab !== null)).toHaveLength(8);
  });

  it('刷脸打卡：不转头，正对 0.9 秒抓 start、0.5 秒后抓 end', () => {
    expect(captureScript('punch', [])).toEqual([
      { say: '请正对镜头', waitMs: 900, grab: 'start' },
      { say: '', waitMs: 500, grab: 'end' },
    ]);
  });

  it('开拍前先转好的几句语音（不重复）', () => {
    expect(scriptPhrases('enroll', ['left', 'right'])).toEqual(['请正对镜头', '请慢慢向左转头', '请慢慢向右转头', '请再正对镜头', '录好了', '没录好，请再来一次']);
    expect(scriptPhrases('punch', [])).toEqual(['请正对镜头']);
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
