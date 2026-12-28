// 沈阳泰格锁具系统 V4.0 衣柜柜锁桥单元与端到端 HTTP 测试（不要数据库）：
//   ① 柜号映射（普通柜、女宾柜、VIP 柜、单柜例外、自弹锁 qrCode、联调白名单）与反向还原；
//   ② 宽容解析泰格数字/字符串双格式回包与 4 种标准错误码；
//   ③ 同步异常判定（computeLockerSyncIssues）；
//   ④ 真实 HTTP 联调：createLockerController(http) → startTaigeLockerBridge → startMockTaigeServer，
//      覆盖心跳、进场解锁、空闲关锁、远程开锁、状态查询、卡号查询、超时/5xx 读回核对与 /sendCabinetStatus 回调过滤转发。
import { createServer } from 'node:http';
import { createServer as createTcpServer, type AddressInfo } from 'node:net';
import { expect } from 'vitest';
import { test } from './steps';
import { computeLockerSyncIssues } from '../src/shared/lockers';
import { createLockerController } from '../src/server/devices/locker-controller';
import {
  normalizeTaigeCardUid,
  parseTaigeAnswer,
  parseTaigeRunMode,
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
    // 实机无分区号 + 忽略性别筛选模式（适配泰格 c_HandplateSpaceCode='' 且全店数字柜号唯一）
    expect(resolveTaigeClothesRef({ code: 'A8060', zone: 'male', kind: 'normal' }, { omitSpaceCode: true, omitSex: true })).toEqual({
      cabinetTypeName: '男常规衣柜',
      cabinetTypeId: '5',
      cabinetSpaceCode: '',
      cabinetSerialNumber: '8060',
      cabinetSex: '',
      qrCode: '',
    });
    expect(resolveTaigeClothesRef({ code: 'A6001', zone: 'female', kind: 'normal' }, { omitSpaceCode: true, omitSex: true })).toEqual({
      cabinetTypeName: '女常规衣柜',
      cabinetTypeId: '15',
      cabinetSpaceCode: '',
      cabinetSerialNumber: '6001',
      cabinetSex: '',
      qrCode: '',
    });
    // 未绑卡占位芯片号 00000000 过滤为 null；泰格 V6.2.4 脏柜模式 4/5 与消费蓝光模式 2 解析准确
    expect(normalizeTaigeCardUid('00000000')).toBeNull();
    expect(normalizeTaigeCardUid('1000008060')).toBe('1000008060');
    expect(parseTaigeRunMode('2')).toBe('consumption');
    expect(parseTaigeRunMode('2', { consumptionAsOut: true })).toBe('out');
    expect(parseTaigeRunMode('4')).toBe('out');
    expect(parseTaigeRunMode('5')).toBe('out');
  });

  await step('宽容解析泰格数字与字符串双格式回包及标准错误码', () => {
    expect(parseTaigeAnswer({ lidoId: 16, status: 1, errorId: 0, data: [{ a: 1 }] })).toMatchObject({ ok: true, errorId: '0', data: [{ a: 1 }] });
    expect(parseTaigeAnswer({ lidoId: '16', status: '1', errorId: '0', data: [] })).toMatchObject({ ok: true, errorId: '0' });
    expect(parseTaigeAnswer({ lidoId: '16', status: '0', errorId: '1', data: [] })).toMatchObject({ ok: false, errorId: '1', message: expect.stringContaining('lidoId') });
    expect(parseTaigeAnswer({ lidoId: 16, status: 0, errorId: 3, data: [] })).toMatchObject({ ok: false, errorId: '3', message: expect.stringContaining('控制锁具') });
    expect(parseTaigeAnswer('bad')).toMatchObject({ ok: false, errorId: 'INVALID' });
  });

  await step('同步异常判定：下发失败/待确认、硬件故障、在店与远端模式不一致、芯片号不一致', () => {
    expect(
      computeLockerSyncIssues({
        inStore: true,
        syncStatus: 'synced',
        remoteMode: 'in',
        remoteRunStatus: 'ok',
        remoteCardUid: '04A1B2C3',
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
    ).toEqual(['hardware_fault', 'sync_error', 'mode_mismatch', 'card_mismatch']);
    expect(
      computeLockerSyncIssues({
        inStore: false,
        serviceStatus: 'cleaning',
        syncStatus: 'synced',
        remoteMode: 'out',
        remoteRunStatus: 'ok',
        remoteCardUid: null,
        localCardUid: '04A1B2C3',
      }),
    ).toEqual([]);
    expect(
      computeLockerSyncIssues({
        inStore: false,
        serviceStatus: 'cleaning',
        syncStatus: 'synced',
        remoteMode: 'in',
        remoteRunStatus: 'ok',
        remoteCardUid: null,
        localCardUid: '04A1B2C3',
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

      // 字符串格式：进场暖光解锁 + 远程开柜 + 离场蓝光待清洁 + 空闲灭灯关锁
      expect(await ctl.setClothesMode({ code: 'A8060', zone: 'male', kind: 'normal' }, 'in')).toMatchObject({ ok: true, uncertain: false });
      expect(taige.cabinets.get('A|8060|1')?.runMode).toBe('1');
      expect(await ctl.open('A8060', { zone: 'male', kind: 'normal' })).toMatchObject({ opened: true, uncertain: false });
      expect(taige.cabinets.get('A|8060|1')?.openCount).toBe(1);
      expect(await ctl.setClothesMode({ code: 'A8060', zone: 'male', kind: 'normal' }, 'out')).toMatchObject({ ok: true, uncertain: false });
      expect(taige.cabinets.get('A|8060|1')?.runMode).toBe('2');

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

    await step('实机无分区号（omitSpaceCode + omitSex）：批量查询反推柚子柜号、空状态判未知、消费/脏柜模式还原为 out', async () => {
      const flatTaige = await startMockTaigeServer({ lidoId: '99', numericResponse: false });
      // 模拟无分区号门店：所有柜 spaceCode=""；6089 虽属女宾柜但泰格侧误录为男（sex='1'）
      flatTaige.setCabinet('6001', { spaceCode: '', serialNumber: '6001', sex: '0', cardNumber: '1000006001' });
      flatTaige.setCabinet('8060', { spaceCode: '', serialNumber: '8060', sex: '1', cardNumber: '1000008060', runStatus: '1' });
      flatTaige.setCabinet('6089', { spaceCode: '', serialNumber: '6089', sex: '1', cardNumber: '00000000' });
      const flatForwarded: unknown[] = [];
      const flatYuzu = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c as Buffer));
        req.on('end', () => {
          flatForwarded.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, updated: 1 }));
        });
      });
      await new Promise<void>((r) => flatYuzu.listen(0, '127.0.0.1', () => r()));
      const flatYuzuUrl = `http://127.0.0.1:${(flatYuzu.address() as AddressInfo).port}`;
      const flatBridge = await startTaigeLockerBridge({
        token,
        taigeUrl: flatTaige.url,
        lidoId: '99',
        yuzuUrl: flatYuzuUrl,
        logLevel: 'silent',
        mapping: { omitSpaceCode: true, omitSex: true },
      });
      try {
        const flatCtl = createLockerController({
          driver: 'http',
          bridgeUrl: flatBridge.url,
          bridgeToken: token,
          capabilities: ['open', 'sync'],
          autoRelease: false,
          storeId: 1,
        });
        // 离场待清洁默认走 /clothes/setCabinetConsumption（runMode='2'），查询时反推回 A6001 / A8060 / A6089 且 runMode='out'
        expect(await flatCtl.setClothesMode({ code: 'A6001', zone: 'female', kind: 'normal' }, 'out')).toMatchObject({ ok: true });
        expect(flatTaige.cabinets.get('|6001|0')?.runMode).toBe('2');
        const st = await flatCtl.clothesStatus([
          { code: 'A6001', zone: 'female', kind: 'normal' },
          { code: 'A8060', zone: 'male', kind: 'normal' },
          { code: 'A6089', zone: 'female', kind: 'normal' },
        ]);
        expect(st).toEqual([
          { code: 'A6001', known: true, runMode: 'out', runStatus: 'ok', sellStatus: 'unsold', handStatus: 'absent', cardUid: null },
          { code: 'A8060', known: true, runMode: 'free', runStatus: 'comm_fault', sellStatus: 'unsold', handStatus: 'absent', cardUid: null },
          { code: 'A6089', known: true, runMode: 'free', runStatus: 'ok', sellStatus: 'unsold', handStatus: 'absent', cardUid: null },
        ]);
        const cards = await flatCtl.clothesCards([
          { code: 'A6001', zone: 'female', kind: 'normal' },
          { code: 'A8060', zone: 'male', kind: 'normal' },
          { code: 'A6089', zone: 'female', kind: 'normal' },
        ]);
        expect(cards).toEqual([
          { code: 'A6001', cardUid: '1000006001', known: true },
          { code: 'A8060', cardUid: '1000008060', known: true },
          { code: 'A6089', cardUid: null, known: true },
        ]);
        // 泰格主动推送脏柜模式 runMode=5 与消费模式 runMode=2 均归口为 out
        const pushRes = await fetch(`${flatBridge.url}/sendCabinetStatus`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            lidoId: '99',
            command: 'A2',
            data: [
              { cabinetSort: '1', cabinetSpaceCode: '', cabinetSerialNumber: '6001', cabinetSex: '0', runMode: '5', runStatus: '0', sellStatus: '1', handStatus: '0' },
              { cabinetSort: '1', cabinetSpaceCode: '', cabinetSerialNumber: '8060', cabinetSex: '1', runMode: '2', runStatus: '0', sellStatus: '1', handStatus: '0' },
            ],
          }),
        });
        expect(await pushRes.json()).toMatchObject({ status: 1, errorId: 0 });
        expect(flatForwarded[0]).toMatchObject({
          command: 'A2',
          items: [
            { code: '6001', runMode: 'out', runStatus: 'ok' },
            { code: '8060', runMode: 'out', runStatus: 'ok' },
          ],
        });
        // 自定义 outEndpoint=/clothes/setCabinetOut 仍照旧生效；泰格返回空状态行判 known=false
        const customFetch = (async (url: string) => {
          if (url.includes('/clothes/getCabinetStatus')) {
            return new Response(
              JSON.stringify({
                lidoId: '99',
                status: '1',
                errorId: '0',
                data: [{ cabinetSpaceCode: '', cabinetSerialNumber: '9999', cabinetSex: '', cardNumber: null, runStatus: '', sellStatus: '' }],
              }),
            );
          }
          return new Response(JSON.stringify({ lidoId: '99', status: '1', errorId: '0', data: [] }));
        }) as typeof fetch;
        const customBridge = await startTaigeLockerBridge({
          token,
          taigeUrl: 'http://127.0.0.1:9001',
          lidoId: '99',
          logLevel: 'silent',
          mapping: { omitSpaceCode: true, omitSex: true, outEndpoint: '/clothes/setCabinetOut' },
          fetchImpl: customFetch,
        });
        try {
          const miss = await customBridge.client.getClothesStatus([{ code: 'A9999', zone: 'male', kind: 'normal' }]);
          expect(miss).toEqual([{ code: 'A9999', known: false, runMode: null, runStatus: null, sellStatus: null, handStatus: null, cardUid: null }]);
        } finally {
          await customBridge.close();
        }
        // 实机 HTTP/1.0 大小写敏感回归（泰格 SimpleHttpServer 只认精确的 Content-Length 头，不认小写 content-length）
        let rawRequestHead = '';
        const strictTcp = createTcpServer((sock) => {
          let buf = '';
          sock.on('data', (chunk) => {
            buf += chunk.toString('utf8');
            const sep = buf.indexOf('\r\n\r\n');
            if (sep < 0) return;
            rawRequestHead = buf.slice(0, sep);
            const hasExactContentLength = /^Content-Length:\s*\d+/m.test(rawRequestHead);
            const respBody = hasExactContentLength ? JSON.stringify({ lidoId: '99', status: '1', errorId: '0', data: [] }) : '';
            sock.end(`HTTP/1.0 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n${respBody}`);
          });
        });
        await new Promise<void>((r) => strictTcp.listen(0, '127.0.0.1', () => r()));
        try {
          const strictPort = (strictTcp.address() as AddressInfo).port;
          const strictBridge = await startTaigeLockerBridge({
            token,
            taigeUrl: `http://127.0.0.1:${strictPort}`,
            lidoId: '99',
            logLevel: 'silent',
          });
          try {
            expect(await strictBridge.client.heartbeat()).toMatchObject({ ok: true });
            expect(rawRequestHead).toMatch(/^Content-Length:\s*\d+/m);
            expect(rawRequestHead).toMatch(/^Content-Type:\s*application\/json/m);
          } finally {
            await strictBridge.close();
          }
        } finally {
          await new Promise<void>((r) => strictTcp.close(() => r()));
        }
      } finally {
        await flatBridge.close();
        await flatTaige.close();
        await new Promise<void>((r) => flatYuzu.close(() => r()));
      }
    });
  } finally {
    await bridge.close();
    await taige.close();
    await new Promise<void>((r) => yuzuStub.close(() => r()));
  }
});
