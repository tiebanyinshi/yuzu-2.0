// 扫码后柚子播报（店主 2026-11-10，docs/CANTEEN.md 第 18 节，K21；店主 2026-12-09 改词、删句）：每一种结果念哪一句。不连数据库。
//   · 念的四句：扫码成功「开饭！」；认不出是汤崎的人「陌生人，不准吃！」——不是柚子饭堂的码、码对不上、码过期、
//     这个人停用了、没有这位员工、照片里没找到二维码；已经打过卡「打过卡啦！」；不在开饭时间「现在不是开饭时间！」；
//   · 删掉的几种不出声：手动登记成功、没网先记下、别的原因没登记上（不说成「陌生人」）、打开播报时那一句。

import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { faceErrorVoice, faceMissVoice, SCAN_VOICE, SCAN_VOICE_KEYS, SCAN_VOICE_LINES, SCAN_VOICE_RECORDED, scanVoiceIndex, scanVoiceKey } from '../src/client/canteen-kit/scan-voice';

const line = (...args: Parameters<typeof scanVoiceKey>) => {
  const key = scanVoiceKey(...args);
  return key && SCAN_VOICE[key];
};

describe('扫码后柚子念哪一句（店主 2026-12-09）', () => {
  it('店主定的四句一字不差', () => {
    expect(line({ status: 'ok' })).toBe('开饭！');
    expect(line({ status: 'error', code: 'CODE_INVALID' })).toBe('陌生人，不准吃！');
    expect(line({ status: 'already' })).toBe('打过卡啦！');
    expect(line({ status: 'error', code: 'NOT_MEAL_TIME' })).toBe('现在不是开饭时间！');
  });

  it('认不出是汤崎的人都念「陌生人，不准吃！」', () => {
    for (const code of ['CODE_INVALID', 'CODE_EXPIRED', 'EMPLOYEE_INACTIVE', 'NOT_FOUND', 'NO_QR']) {
      expect(line({ status: 'error', code }), code).toBe('陌生人，不准吃！');
    }
    // 手动登记也会被拒（例如这个人刚停用）：照样念
    expect(line({ status: 'error', code: 'EMPLOYEE_INACTIVE' }, true)).toBe('陌生人，不准吃！');
  });

  it('删掉的几种不出声：别的原因没登记上（不说成「陌生人」）、没网先记下、手动登记成功', () => {
    for (const code of ['CLOCK_AHEAD', 'SCAN_TOO_OLD', 'STORE', 'FORBIDDEN', 'BAD_REQUEST', 'STORAGE', 'NETWORK']) {
      expect(scanVoiceKey({ status: 'error', code }), code).toBeNull();
    }
    expect(scanVoiceKey({ status: 'queued' })).toBeNull();
    expect(scanVoiceKey({ status: 'ok' }, true)).toBeNull();
  });

  it('只留店主要的九句：删掉的不再出现在句子表里', () => {
    expect(SCAN_VOICE_KEYS).toEqual(['ok', 'fail', 'already', 'closed', 'faceOk', 'faceMiss', 'faceLook', 'faceSteady', 'faceOne']);
  });

  it('交给 useYuzuVoice 的句子按名字排好', () => {
    expect(SCAN_VOICE_LINES).toHaveLength(SCAN_VOICE_KEYS.length);
    for (const k of SCAN_VOICE_KEYS) expect(SCAN_VOICE_LINES[scanVoiceIndex(k)]).toBe(SCAN_VOICE[k]);
    expect(SCAN_VOICE_RECORDED).toHaveLength(SCAN_VOICE_KEYS.length);
  });

  it('每一句都有录好的声音、目录里没有多出来的（店主 2026-12-09：安卓终端没有中文朗读，少一句录音那一句就念不出来）', () => {
    for (const k of SCAN_VOICE_KEYS) expect(SCAN_VOICE_RECORDED[scanVoiceIndex(k)], k).toBeTruthy();
    const files = readdirSync(fileURLToPath(new URL('../src/client/canteen-kit/scan-voice', import.meta.url)));
    for (const f of files) expect(SCAN_VOICE_KEYS as string[], f).toContain(f.replace(/\.(mp3|m4a|ogg|wav)$/, ''));
  });
});

describe('门口终端刷脸念哪一句（店主 2026-12-07，FV22 改、FV25）', () => {
  it('不念员工名字：刷脸的句子里都没有名字的位置', () => {
    for (const k of SCAN_VOICE_KEYS) expect(SCAN_VOICE[k]).not.toMatch(/[{}]/);
  });
  it('自动刷脸还要再认：没看清、画面晃、不止一个人提醒一句；认不出的先不出声（免得没认完就叫人扫码）', () => {
    expect(SCAN_VOICE[faceMissVoice('no_face', 'retry')!]).toBe('请正对镜头，摘下口罩。');
    expect(SCAN_VOICE[faceMissVoice('unsteady', 'retry')!]).toBe('请站稳别动。');
    expect(SCAN_VOICE[faceMissVoice('many_faces', 'retry')!]).toBe('请一个一个来。');
    for (const r of ['no_match', 'ambiguous', 'unreadable'] as const) expect(faceMissVoice(r, 'retry')).toBeNull();
  });
  it('自动刷脸认完了还是认不出：不管什么原因都念「没认出来，请扫饭卡码！」', () => {
    for (const r of ['no_face', 'many_faces', 'unsteady', 'unreadable', 'no_match', 'ambiguous'] as const) expect(faceMissVoice(r, 'final')).toBe('faceMiss');
  });
  it('手动点的：能照着改的提醒一句（再点一次），别的请扫饭卡码', () => {
    expect(faceMissVoice('no_face', 'manual')).toBe('faceLook');
    expect(faceMissVoice('no_match', 'manual')).toBe('faceMiss');
    expect(faceMissVoice('ambiguous', 'manual')).toBe('faceMiss');
  });
  it('刷脸被拒绝：不在开饭时间；刚停用或撤回了同意当认不出；别的（连不上、忙不过来、排队太久、存不了）不出声（店主 2026-12-09）', () => {
    expect(SCAN_VOICE[faceErrorVoice('NOT_MEAL_TIME')!]).toBe('现在不是开饭时间！');
    expect(faceErrorVoice('FACE_CHANGED')).toBe('faceMiss');
    for (const c of ['FACE_UNAVAILABLE', 'FACE_TIMEOUT', 'NETWORK', 'STORAGE', 'OP_ABANDONED']) expect(faceErrorVoice(c), c).toBeNull();
  });
});
