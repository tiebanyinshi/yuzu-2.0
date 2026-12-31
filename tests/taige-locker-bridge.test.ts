// 沈阳泰格锁具系统 V4.0 衣柜柜锁桥单元与端到端 HTTP 测试（不要数据库）：
//   ① 柜号映射（普通柜、女宾柜、VIP 柜、单柜例外、自弹锁 qrCode、联调白名单）与反向还原；
//   ② 宽容解析泰格数字/字符串双格式回包与 4 种标准错误码；
//   ③ 同步异常判定（computeLockerSyncIssues）；
//   ④ 真实 HTTP 联调：createLockerController(http) → startTaigeLockerBridge → startMockTaigeServer，
//      覆盖心跳、进场解锁、空闲关锁、远程开锁、状态查询、卡号查询、超时/5xx 读回核对与 /sendCabinetStatus 回调过滤转发。
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect } from 'vitest';
import { test } from './steps';
import { computeLockerSyncIssues, isLockerNeedsCleaning } from '../src/shared/lockers';
import { createLockerController } from '../src/server/devices/locker-controller';
import { applyServerNetTuning, resolveDnsResultOrder } from '../src/server/lib/net-tuning';
import { isNetworkPrinterDisabled } from '../src/server/modules/devices';
import {
  normalizeTaigeCardUid,
  parseTaigeAnswer,
  parseTaigeRunStatus,
  redactTaigeUrl,
  resolveTaigeClothesRef,
  resolveYuzuCodeFromTaige,
  startMockTaigeServer,
  startTaigeLockerBridge,
} from '../src/server/devices/taige-v4-bridge';

test('泰格 V4.0 柜号映射、回包解析与异常判定（不要数据库）', async ({ step }) => {
  await step('普通男/女宾衣柜、纯数字 VIP 柜、单柜例外与自弹锁 qrCode 映射准确并可反向还原', () => {
    expect(resolveTaigeClothesRef({ code: 'A8060', zone: 'male', kind: 'normal' })).toEqual({
      cabinetTypeName: '男常规衣柜',
      cabinetTypeId: '5',
      cabinetSpaceCode: 'A',
      cabinetSerialNumber: '8060',
      cabinetSex: '1',
      qrCode: '',
    });
    expect(resolveTaigeClothesRef({ code: 'D6750', zone: 'female', kind: 'normal' })).toEqual({
      cabinetTypeName: '女常规衣柜',
      cabinetTypeId: '15',
      cabinetSpaceCode: 'D',
      cabinetSerialNumber: '6750',
      cabinetSex: '0',
      qrCode: '',
    });
    expect(resolveTaigeClothesRef({ code: '9058', zone: 'male', kind: 'vip', vipLevel: 2 }, { vipSpaceCode: 'VIP' })).toMatchObject({
      cabinetTypeName: '男VIP衣柜',
      cabinetTypeId: '6',
      cabinetSpaceCode: 'VIP',
      cabinetSerialNumber: '9058',
      cabinetSex: '1',
    });
    // 自弹锁模式：mode 下发时把芯片号写入 qrCode，query 时不写
    expect(resolveTaigeClothesRef({ code: 'A12', zone: 'male', kind: 'normal', cardUid: '04A1B2C3' }, { passCardUidAsQrCode: true }, 'mode')).toMatchObject({
      cabinetSpaceCode: 'A',
      cabinetSerialNumber: '0012',
      qrCode: '04A1B2C3',
    });
    expect(resolveTaigeClothesRef({ code: 'A12', zone: 'male', kind: 'normal', cardUid: '04A1B2C3' }, { passCardUidAsQrCode: true }, 'query').qrCode).toBe('');
    // 单柜例外映射 + 反向还原
    const cfg = { vipSpaceCode: 'VIP', overrides: { '9058': { spaceCode: 'V', serialNumber: '0058', sex: '1' as const } } };
    expect(resolveTaigeClothesRef({ code: '9058', zone: 'male', kind: 'vip' }, cfg)).toMatchObject({ cabinetSpaceCode: 'V', cabinetSerialNumber: '0058', cabinetSex: '1' });
    expect(resolveYuzuCodeFromTaige({ cabinetSpaceCode: 'V', cabinetSerialNumber: '0058', cabinetSex: '1' }, cfg)).toBe('9058');
    expect(resolveYuzuCodeFromTaige({ cabinetSpaceCode: 'VIP', cabinetSerialNumber: '9059', cabinetSex: '1' }, cfg)).toBe('9059');
    expect(resolveYuzuCodeFromTaige({ cabinetSpaceCode: 'A', cabinetSerialNumber: '8060', cabinetSex: '1' }, cfg)).toBe('A8060');

    // 实机无分区编号（omitSpaceCode）与忽略性别筛选（omitSex）：剥离 A/D 前缀、传空性别，单柜 overrides.sex 仍优先
    expect(resolveTaigeClothesRef({ code: 'A6089', zone: 'female', kind: 'normal' }, { omitSpaceCode: true, omitSex: true })).toEqual({
      cabinetTypeName: '女常规衣柜',
      cabinetTypeId: '15',
      cabinetSpaceCode: '',
      cabinetSerialNumber: '6089',
      cabinetSex: '',
      qrCode: '',
    });
    expect(resolveTaigeClothesRef({ code: 'A6089', zone: 'female', kind: 'normal' }, { omitSpaceCode: true, omitSex: true, overrides: { A6089: { sex: '1' } } }).cabinetSex).toBe('1');
  });

  await step('宽容解析泰格数字与字符串双格式回包、标准错误码、实机锁故障码 21 与全零占位卡号过滤', () => {
    expect(parseTaigeAnswer({ lidoId: 16, status: 1, errorId: 0, data: [{ a: 1 }] })).toMatchObject({ ok: true, errorId: '0', data: [{ a: 1 }] });
    expect(parseTaigeAnswer({ lidoId: '16', status: '1', errorId: '0', data: [] })).toMatchObject({ ok: true, errorId: '0' });
    expect(parseTaigeAnswer({ lidoId: '16', status: '0', errorId: '1', data: [] })).toMatchObject({ ok: false, errorId: '1', message: expect.stringContaining('lidoId') });
    expect(parseTaigeAnswer({ lidoId: 16, status: 0, errorId: 3, data: [] })).toMatchObject({ ok: false, errorId: '3', message: expect.stringContaining('控制锁具') });
    expect(parseTaigeAnswer('bad')).toMatchObject({ ok: false, errorId: 'INVALID' });
    expect(parseTaigeRunStatus('0')).toBe('ok');
    expect(parseTaigeRunStatus('1')).toBe('comm_fault');
    expect(parseTaigeRunStatus('2')).toBe('lock_fault');
    expect(parseTaigeRunStatus('21')).toBe('lock_fault');
    expect(parseTaigeRunStatus('')).toBeNull();
    expect(parseTaigeRunStatus('bad')).toBeNull();
    expect(normalizeTaigeCardUid('0000000000')).toBeNull();
    expect(normalizeTaigeCardUid('3940578391')).toBe('3940578391');
    expect(redactTaigeUrl('http://host.docker.internal:19301/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef/lidoId')).toBe('http://host.docker.internal:19301/[REDACTED]/lidoId');
    expect(redactTaigeUrl('http://op:secret123@10.1.1.2:9001')).toBe('http://[REDACTED]@10.1.1.2:9001');
    expect(resolveDnsResultOrder()).toBe('ipv4first');
    expect(resolveDnsResultOrder(' VERBATIM ')).toBe('verbatim');
    expect(() => resolveDnsResultOrder('invalid')).toThrow('YUZU_DNS_ORDER');
    expect(applyServerNetTuning({ YUZU_DNS_ORDER: 'ipv4first' })).toBe('ipv4first');
    expect(isNetworkPrinterDisabled({})).toBe(false);
    expect(isNetworkPrinterDisabled({ PRINTER_NETWORK_DISABLED: 'true' })).toBe(true);
    expect(isNetworkPrinterDisabled({ PRINTER_NETWORK_DISABLED: 'false' })).toBe(false);
  });

  await step('同步异常与免清洁卡待打扫判定：下发失败/待确认、硬件故障、在店与远端模式不一致；忽略芯片号字节序差异', () => {
    expect(
      computeLockerSyncIssues({
        inStore: true,
        syncStatus: 'synced',
        remoteMode: 'in',
        remoteRunStatus: 'ok',
        remoteCardUid: '0499AA11',
        localCardUid: '04A1B2C3',
      }),
    ).toEqual([]);
    expect(
      computeLockerSyncIssues({
        inStore: true,
        syncStatus: 'failed',
        remoteMode: 'free',
        remoteRunStatus: 'lock_fault',
        remoteCardUid: '0499AA11',
        localCardUid: '04A1B2C3',
      }),
    ).toEqual(['hardware_fault', 'sync_error', 'mode_mismatch']);
    expect(
      computeLockerSyncIssues({
        inStore: true,
        syncStatus: 'synced',
        desiredMode: 'consumption',
        remoteMode: 'consumption',
        remoteRunStatus: 'ok',
      }),
    ).toEqual([]);
    expect(
      computeLockerSyncIssues({
        inStore: true,
        syncStatus: 'synced',
        desiredMode: 'in',
        remoteMode: 'consumption',
        remoteRunStatus: 'ok',
      }),
    ).toEqual(['mode_mismatch']);
    expect(
      computeLockerSyncIssues({
        inStore: false,
        syncStatus: 'uncertain',
        remoteMode: 'consumption',
        remoteRunStatus: 'comm_fault',
        remoteCardUid: null,
        localCardUid: '04A1B2C3',
      }),
    ).toEqual(['hardware_fault', 'sync_error', 'mode_mismatch']);

    expect(isLockerNeedsCleaning({ inStore: false, desiredSource: 'checkout' })).toBe(true);
    expect(isLockerNeedsCleaning({ inStore: false, desiredSource: 'swap_out' })).toBe(true);
    expect(isLockerNeedsCleaning({ inStore: false, desiredSource: 'dirty' })).toBe(true);
    expect(isLockerNeedsCleaning({ inStore: false, desiredSource: 'cleaned' })).toBe(false);
    expect(isLockerNeedsCleaning({ inStore: false, desiredSource: 'cancel' })).toBe(false);
    expect(isLockerNeedsCleaning({ inStore: true, desiredSource: 'checkout' })).toBe(false);
  });
});

test('泰格 V4.0 柜锁桥端到端 HTTP 联调（不要数据库）', async ({ step }) => {
  const token = 't'.repeat(32);
  const taige = await startMockTaigeServer({ lidoId: '16', numericResponse: false });
  taige.setCabinet('A8060', { cardNumber: '04A1B2C3', sex: '1' });
  taige.setCabinet('9058', { spaceCode: 'VIP', serialNumber: '9058', sex: '1', cardNumber: '04B2C3D4' });

  const forwarded: Array<{ auth: string | undefined; body: unknown }> = [];
  const yuzuStub = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      forwarded.push({ auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, updated: 1 }));
    });
  });
  await new Promise<void>((r) => yuzuStub.listen(0, '127.0.0.1', () => r()));
  const yuzuUrl = `http://127.0.0.1:${(yuzuStub.address() as AddressInfo).port}`;

  const bridge = await startTaigeLockerBridge({
    token,
    taigeUrl: taige.url,
    lidoId: '16',
    yuzuUrl,
    logLevel: 'silent',
    mapping: { vipSpaceCode: 'VIP', allowedCodes: ['A8060', '9058'] },
  });

  try {
    const ctl = createLockerController({
      driver: 'http',
      bridgeUrl: bridge.url,
      bridgeToken: token,
      capabilities: ['open', 'sync'],
      autoRelease: false,
      storeId: 1,
    });

    await step('心跳、未授权拦截、白名单拦截与数字/字符串双格式切换均正常', async () => {
      expect(await bridge.client.heartbeat()).toMatchObject({ ok: true });
      expect((await fetch(`${bridge.url}/health`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
      // 不在白名单内的柜被拦截，不打到泰格
      const blocked = await ctl.setClothesMode({ code: 'B9999', zone: 'male', kind: 'normal' }, 'in');
      expect(blocked).toMatchObject({ ok: false, uncertain: false, message: expect.stringContaining('白名单') });

      // 字符串格式：进场解锁 + 消费禁开临时锁柜 + 远程开柜 + 空闲关锁
      expect(await ctl.setClothesMode({ code: 'A8060', zone: 'male', kind: 'normal' }, 'in')).toMatchObject({ ok: true, uncertain: false });
      expect(taige.cabinets.get('A|8060|1')?.runMode).toBe('1');
      expect(await ctl.setClothesMode({ code: 'A8060', zone: 'male', kind: 'normal' }, 'consumption')).toMatchObject({
        ok: true,
        mode: 'consumption',
        uncertain: false,
        message: expect.stringContaining('消费禁开'),
      });
      expect(taige.cabinets.get('A|8060|1')?.runMode).toBe('2');
      expect(await ctl.open('A8060', { zone: 'male', kind: 'normal' })).toMatchObject({ opened: true, uncertain: false });
      expect(taige.cabinets.get('A|8060|1')?.openCount).toBe(1);

      // 切换数字格式回包（兼容 Word 文档示例）
      taige.numericResponse = true;
      expect(await ctl.setClothesMode({ code: '9058', zone: 'male', kind: 'vip', vipLevel: 2 }, 'in')).toMatchObject({ ok: true });
      expect(taige.cabinets.get('VIP|9058|1')?.runMode).toBe('1');
      expect(await ctl.setClothesMode({ code: 'A8060', zone: 'male', kind: 'normal' }, 'free')).toMatchObject({ ok: true });
      expect(taige.cabinets.get('A|8060|1')?.runMode).toBe('0');
    });

    await step('状态查询与卡号查询可批量返回，并正确拆解两字节运行状态', async () => {
      const statuses = await ctl.clothesStatus([
        { code: 'A8060', zone: 'male', kind: 'normal' },
        { code: '9058', zone: 'male', kind: 'vip', vipLevel: 2 },
      ]);
      expect(statuses).toEqual([
        { code: 'A8060', known: true, runMode: 'free', runStatus: 'ok', sellStatus: 'unsold', handStatus: 'absent', cardUid: null },
        { code: '9058', known: true, runMode: 'in', runStatus: 'ok', sellStatus: 'sold', handStatus: 'absent', cardUid: null },
      ]);
      const cards = await ctl.clothesCards([
        { code: 'A8060', zone: 'male', kind: 'normal' },
        { code: '9058', zone: 'male', kind: 'vip', vipLevel: 2 },
      ]);
      expect(cards).toEqual([
        { code: 'A8060', cardUid: '04A1B2C3', known: true },
        { code: '9058', cardUid: '04B2C3D4', known: true },
      ]);
    });

    await step('结果待确认：桥返回 500 时回查 /clothes/status，远端已到目标模式则按成功算，未到目标则标 uncertain', async () => {
      // 泰格返回 HTTP 500：桥转给柚子 500，控制器回查状态也 500 → uncertain
      taige.failWith = { httpStatus: 500 };
      const u1 = await ctl.setClothesMode({ code: 'A8060', zone: 'male', kind: 'normal' }, 'in');
      expect(u1).toMatchObject({ ok: false, uncertain: true });
      taige.failWith = null;

      // 模拟单次写超时、但远端已经生效：读回确认直接判成功
      const fakeFetch = (async (url: string) => {
        if (url.endsWith('/clothes/mode')) throw new Error('timeout');
        return new Response(JSON.stringify({ items: [{ code: 'A8060', known: true, runMode: 'in', runStatus: 'ok', sellStatus: 'sold', handStatus: 'absent', cardUid: null }] }));
      }) as typeof fetch;
      const recoverCtl = createLockerController({ driver: 'http', bridgeUrl: 'http://bridge', bridgeToken: token, capabilities: ['sync'], autoRelease: false, storeId: 1 }, fakeFetch);
      const okReadback = await recoverCtl.setClothesMode({ code: 'A8060', zone: 'male', kind: 'normal' }, 'in');
      expect(okReadback).toMatchObject({ ok: true, uncertain: false, message: expect.stringContaining('查泰格状态') });
    });

    await step('泰格主动推送 /sendCabinetStatus：错 lidoId 拒收，只转发衣柜（cabinetSort=1）、自动忽略鞋柜（cabinetSort=0）', async () => {
      const badRes = await fetch(`${bridge.url}/sendCabinetStatus`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ lidoId: '999', command: 'A2', data: [] }),
      });
      expect(await badRes.json()).toMatchObject({ status: 0, errorId: 1 });
      expect(forwarded).toHaveLength(0);

      const goodRes = await fetch(`${bridge.url}/sendCabinetStatus`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          lidoId: '16',
          command: 'A2',
          data: [
            { cabinetSort: 0, cabinetSpaceCode: 'S', cabinetSerialNumber: '0001', cabinetSex: 1, runMode: 1, runStatus: 0, sellStatus: 2, handStatus: 0 },
            { cabinetSort: 1, cabinetSpaceCode: 'A', cabinetSerialNumber: '8060', cabinetSex: 1, runMode: 1, runStatus: 2, sellStatus: 2, handStatus: 1 },
          ],
        }),
      });
      expect(await goodRes.json()).toMatchObject({ status: 1, errorId: 0 });
      expect(forwarded).toHaveLength(1);
      expect(forwarded[0]).toEqual({
        auth: `Bearer ${token}`,
        body: {
          command: 'A2',
          items: [{ code: 'A8060', known: true, runMode: 'in', runStatus: 'lock_fault', sellStatus: 'sold', handStatus: 'present', cardUid: null }],
        },
      });
    });
  } finally {
    await bridge.close();
    await taige.close();
    await new Promise<void>((r) => yuzuStub.close(() => r()));
  }
});

test('泰格 V6.2.4 实机模式：无分区编号、忽略性别录反、空行判未知与锁故障码 21（不要数据库）', async ({ step }) => {
  const token = 'l'.repeat(32);
  const taige = await startMockTaigeServer({ lidoId: '387', strictQuery: true });
  // 模拟门店实机：cabinetSpaceCode 均为空；女柜 A6089 在泰格库被录为 sex="1"；A6001 正常；A8062 锁故障 runStatus="21"
  taige.setCabinet('6001', { spaceCode: '', serialNumber: '6001', sex: '0', runStatus: '0', cardNumber: '3940578391' });
  taige.setCabinet('6089', { spaceCode: '', serialNumber: '6089', sex: '1', runStatus: '0', cardNumber: '0000000000' });
  taige.setCabinet('8062', { spaceCode: '', serialNumber: '8062', sex: '1', runStatus: '21', cardNumber: '3662118487' });

  const forwarded: Array<Record<string, unknown>> = [];
  const yuzuStub = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      forwarded.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, updated: 1 }));
    });
  });
  await new Promise<void>((r) => yuzuStub.listen(0, '127.0.0.1', () => r()));
  const yuzuUrl = `http://127.0.0.1:${(yuzuStub.address() as AddressInfo).port}`;

  const bridge = await startTaigeLockerBridge({
    token,
    taigeUrl: taige.url,
    lidoId: '387',
    yuzuUrl,
    logLevel: 'silent',
    mapping: { omitSpaceCode: true, omitSex: true },
  });
  const bridgeWithSex = await startTaigeLockerBridge({
    token,
    taigeUrl: taige.url,
    lidoId: '387',
    yuzuUrl,
    logLevel: 'silent',
    mapping: { omitSpaceCode: true, omitSex: false },
  });

  try {
    const ctl = createLockerController({
      driver: 'http',
      bridgeUrl: bridge.url,
      bridgeToken: token,
      capabilities: ['open', 'sync'],
      autoRelease: false,
      storeId: 1,
    });

    await step('进场/空闲正确命中空分区实机柜，批量状态/卡号准确还原柜号、识别故障码 21 并把查无此柜判 known=false', async () => {
      expect(await ctl.setClothesMode({ code: 'A6001', zone: 'female', kind: 'normal' }, 'in')).toMatchObject({ ok: true });
      expect(taige.cabinets.get('|6001|0')?.runMode).toBe('1');
      expect(await ctl.setClothesMode({ code: 'A6089', zone: 'female', kind: 'normal' }, 'in')).toMatchObject({ ok: true });
      expect(taige.cabinets.get('|6089|1')?.runMode).toBe('1');
      expect(await ctl.setClothesMode({ code: 'A6001', zone: 'female', kind: 'normal' }, 'free')).toMatchObject({ ok: true });
      expect(taige.cabinets.get('|6001|0')?.runMode).toBe('0');

      const statuses = await ctl.clothesStatus([
        { code: 'A6001', zone: 'female', kind: 'normal' },
        { code: 'A6089', zone: 'female', kind: 'normal' },
        { code: 'A8062', zone: 'male', kind: 'normal' },
        { code: 'Z9999', zone: 'male', kind: 'normal' },
      ]);
      expect(statuses).toEqual([
        { code: 'A6001', known: true, runMode: 'free', runStatus: 'ok', sellStatus: 'unsold', handStatus: 'absent', cardUid: null },
        { code: 'A6089', known: true, runMode: 'in', runStatus: 'ok', sellStatus: 'sold', handStatus: 'absent', cardUid: null },
        { code: 'A8062', known: true, runMode: 'free', runStatus: 'lock_fault', sellStatus: 'unsold', handStatus: 'absent', cardUid: null },
        { code: 'Z9999', known: false, runMode: null, runStatus: null, sellStatus: null, handStatus: null, cardUid: null },
      ]);

      const cards = await ctl.clothesCards([
        { code: 'A6001', zone: 'female', kind: 'normal' },
        { code: 'A6089', zone: 'female', kind: 'normal' },
        { code: 'Z9999', zone: 'male', kind: 'normal' },
      ]);
      expect(cards).toEqual([
        { code: 'A6001', cardUid: '3940578391', known: true },
        { code: 'A6089', cardUid: null, known: true },
        { code: 'Z9999', cardUid: null, known: false },
      ]);
    });

    await step('omitSpaceCode 且未忽略性别时，/sendCabinetStatus 推送纯数字柜号并附带 zone 消歧提示', async () => {
      const res = await fetch(`${bridgeWithSex.url}/sendCabinetStatus`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          lidoId: '387',
          command: 'A2',
          data: [{ cabinetSort: '1', cabinetSpaceCode: '', cabinetSerialNumber: '6001', cabinetSex: '0', runMode: '1', runStatus: '21', sellStatus: '2', handStatus: '0' }],
        }),
      });
      expect(await res.json()).toMatchObject({ status: 1, errorId: 0 });
      expect(forwarded).toHaveLength(1);
      expect(forwarded[0]).toEqual({
        command: 'A2',
        items: [{ code: '6001', zone: 'female', known: true, runMode: 'in', runStatus: 'lock_fault', sellStatus: 'sold', handStatus: 'absent', cardUid: null }],
      });
    });
    await step('直连泰格保留 PascalCase Content-Length 请求头（防 V6.2.4 实机大小写敏感漏读请求体）', async () => {
      const seenHeaderNames: string[] = [];
      const strictServer = createServer((req, res) => {
        for (let i = 0; i < req.rawHeaders.length; i += 2) seenHeaderNames.push(req.rawHeaders[i]!);
        const hasExact = seenHeaderNames.includes('Content-Length');
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c as Buffer));
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'text/html', Connection: 'close' });
          // 复现泰格 V6.2.4 实机行为：未见到精确 PascalCase "Content-Length" 时直接返回 0 字节空响应
          res.end(hasExact ? JSON.stringify({ errorId: '0', lidoId: '387', status: '1' }) : '');
        });
      });
      await new Promise<void>((r) => strictServer.listen(0, '127.0.0.1', () => r()));
      try {
        const port = (strictServer.address() as AddressInfo).port;
        const strictBridge = await startTaigeLockerBridge({
          token,
          taigeUrl: `http://127.0.0.1:${port}`,
          lidoId: '387',
          localAddress: '127.0.0.1',
          logLevel: 'silent',
        });
        try {
          // 免鉴权 GET /ping 返回 200（供通用服务器健康探针零 401 噪音探活），而 POST /health 无鉴权仍返回 401
          const pingRes = await fetch(`${strictBridge.url}/ping`);
          expect(pingRes.status).toBe(200);
          expect(await pingRes.json()).toEqual({ ok: true });
          const unauthHealth = await fetch(`${strictBridge.url}/health`, { method: 'POST', body: '{}' });
          expect(unauthHealth.status).toBe(401);

          const res = await fetch(`${strictBridge.url}/health`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
            body: '{}',
          });
          expect(res.status).toBe(200);
          expect(await res.json()).toMatchObject({ ok: true });
          expect(seenHeaderNames).toContain('Content-Length');
        } finally {
          await strictBridge.close();
        }
        await expect(
          startTaigeLockerBridge({
            token,
            taigeUrl: `http://127.0.0.1:${port}`,
            lidoId: '387',
            localAddress: 'not-an-ip',
            logLevel: 'silent',
          }),
        ).rejects.toThrow('localAddress');
      } finally {
        await new Promise<void>((r) => strictServer.close(() => r()));
      }
    });
  } finally {
    await bridge.close();
    await bridgeWithSex.close();
    await taige.close();
    await new Promise<void>((r) => yuzuStub.close(() => r()));
  }
});
