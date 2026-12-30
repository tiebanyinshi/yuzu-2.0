// 容器内可用 docker compose exec app node dist/server/cli.js --help。帮助不需要配置、数据库或网络。
import { randomBytes } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type { AppEnv } from './config';
import type { MockPrinterMode } from './devices/mock-printer';
import { flag, usage } from './cli/arguments';
import { applyServerNetTuning } from './lib/net-tuning';

/** 逐行读标准输入（模拟设备的命令行） */
function onStdinLines(handle: (line: string) => void | Promise<void>) {
  process.stdin.setEncoding('utf8');
  let buf = '';
  process.stdin.on('data', (chunk: string) => {
    buf += chunk;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) void handle(line);
    }
  });
}

// 设备、底图和离线备份只载入所选命令的依赖。先拒绝明文参数，再读配置或加载业务模块。
async function offlineCommand(command: string | undefined, args: string[]): Promise<boolean> {
  switch (command) {
    case 'device-selftest': {
      const { runDeviceSelftest } = await import('./devices/selftest');
      const r = await runDeviceSelftest((line) => console.log(line));
      console.log(r.ok ? `✓ 硬件连接自检 ${r.checks.length} 项全部通过（模拟打印机、模拟桥，不连数据库、不要真机）` : `✗ 有 ${r.checks.filter((c) => !c.ok).length} 项没通过`);
      if (!r.ok) process.exitCode = 1;
      return true;
    }
    case 'device-printer-mock': {
      const { decodePrintedText } = await import('./devices/escpos');
      const { MOCK_PRINTER_MODES, startMockPrinter } = await import('./devices/mock-printer');
      const mode = (flag(args, 'mode') ?? 'normal') as MockPrinterMode;
      if (!MOCK_PRINTER_MODES.includes(mode)) throw new Error(`--mode 只能是 ${MOCK_PRINTER_MODES.join(' / ')}`);
      const printer = await startMockPrinter({ host: flag(args, 'host') ?? '127.0.0.1', port: Number(flag(args, 'port') ?? 9100), mode });
      printer.onJob = (job) => console.log(`── 收到打印内容 ${job.length} 字节 ──\n${decodePrintedText(job)}\n──────────`);
      console.log(`模拟打印机在 ${printer.host}:${printer.port}（${mode}）。输入 mode <${MOCK_PRINTER_MODES.join('|')}>、stop（拔线）、start（插回）、quit`);
      onStdinLines(async (line) => {
        const [cmd, arg] = line.split(/\s+/);
        if (cmd === 'mode' && MOCK_PRINTER_MODES.includes(arg as MockPrinterMode)) printer.setMode(arg as MockPrinterMode);
        else if (cmd === 'stop') await printer.stop();
        else if (cmd === 'start') await printer.start();
        else if (cmd === 'quit') {
          await printer.close();
          process.exit(0);
        } else return console.log('不认识的命令');
        console.log('✓');
      });
      await new Promise(() => {});
      return true;
    }
    case 'device-usb-relay': {
      const { cupsSink, cupsStatus, deviceFileSink, dirSink, startUsbRelay } = await import('./devices/usb-relay');
      const { clockIn, storeTimeZone } = await import('./lib/dates');
      const port = Number(flag(args, 'port') ?? 9100);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port 填 1–65535 的端口（每台打印机一个）');
      const printer = flag(args, 'printer');
      const device = flag(args, 'device');
      const dir = flag(args, 'dir');
      if ([printer, device, dir].filter(Boolean).length !== 1) throw new Error('--printer（CUPS 队列名，lpstat -p 能看到）、--device（如 /dev/usb/lp0）、--dir（只存文件、不打印）三选一');
      const sink = printer ? cupsSink(printer) : device ? deviceFileSink(device) : dirSink(dir!);
      const allow = (flag(args, 'allow') ?? '')
        .split(/[,;\s]+/)
        .map((x) => x.trim())
        .filter(Boolean);
      const status = printer && !args.includes('--no-status') ? cupsStatus(printer) : undefined;
      const relay = await startUsbRelay({ host: flag(args, 'listen') ?? '0.0.0.0', port, sink, status, allow, log: (line) => console.log(`${clockIn(storeTimeZone())} ${line}`) });
      console.log(
        `USB 打印中继在 ${relay.host}:${relay.port} → ${printer ? `打印队列「${printer}」` : device ? `设备文件 ${device}` : `目录 ${dir}（不打印）`}${allow.length ? `；只接受 ${allow.join('、')}` : ''}`,
      );
      console.log('后台「设备」登记这台打印机：接法选「经打印服务器」，IP 填这台电脑的局域网 IP，端口填上面的端口。Ctrl+C 停止。');
      await new Promise(() => {});
      return true;
    }
    case 'device-bridge-mock': {
      const { DEFAULT_BRIDGE_PORT } = await import('@shared/devices');
      const { startMockBridge } = await import('./devices/mock-bridge');
      const bridge = await startMockBridge({ host: '127.0.0.1', port: Number(flag(args, 'port') ?? DEFAULT_BRIDGE_PORT), terminal: (flag(args, 'terminal') ?? 'TRM-MOCK-01').toUpperCase() });
      console.log(`模拟设备服务在 ${bridge.url}（终端 ${bridge.terminal}；设备 ${bridge.devices.map((d) => d.key).join('、')}）`);
      console.log('输入 card <卡号>、scan <条码>、nfc <卡号>、unplug <键>、plug <键>、fail、quit');
      const auto = Number(flag(args, 'auto') ?? 0);
      if (auto > 0) {
        let n = 0;
        setInterval(() => {
          n += 1;
          bridge.sendCard(`00${String(10000000 + n)}`);
          bridge.sendScan(`690${String(1000000000 + n)}`);
        }, auto * 1000);
      }
      onStdinLines(async (line) => {
        const [cmd, arg] = line.split(/\s+/);
        if (cmd === 'card' && arg) bridge.sendCard(arg);
        else if (cmd === 'scan' && arg) bridge.sendScan(arg);
        else if (cmd === 'nfc' && arg) bridge.sendCard(arg, 'nfc');
        else if (cmd === 'unplug' && arg) bridge.setDevice(arg, 'offline', 'DEVICE_OFFLINE');
        else if (cmd === 'plug' && arg) bridge.setDevice(arg, 'online');
        else if (cmd === 'fail') bridge.failRead();
        else if (cmd === 'quit') {
          await bridge.close();
          process.exit(0);
        } else return console.log('不认识的命令');
        console.log(`✓（${bridge.clients()} 个页面连着）`);
      });
      await new Promise(() => {});
      return true;
    }
    case 'locker-bridge-mock': {
      const { startMockLockerBridge } = await import('./devices/mock-locker-bridge');
      const token = flag(args, 'token') ?? randomBytes(24).toString('hex');
      if (token.length < 32) throw new Error('--token 至少 32 个字符（门店系统的 LOCKER_BRIDGE_TOKEN 也要这么长）');
      const bridge = await startMockLockerBridge({ host: '127.0.0.1', port: Number(flag(args, 'port') ?? 9300), token });
      console.log(`模拟柜锁桥在 ${bridge.url}`);
      console.log(`门店系统的 .env：LOCKER_DRIVER=http、LOCKER_BRIDGE_URL=${bridge.url}、LOCKER_BRIDGE_TOKEN=${token}、LOCKER_CAPABILITIES=open,doors,card,select,sync`);
      console.log('输入 card <芯片号>（放一张空白卡）、remove（拿走）、show（看现在的卡）、take <手机柜号> <芯片号>（客人刷手牌占手机柜）、free <手机柜号>、phones、quit');
      onStdinLines(async (line) => {
        const [cmd, arg, arg2] = line.split(/\s+/);
        if (cmd === 'card' && arg) bridge.hardware.place(arg);
        else if (cmd === 'remove') bridge.hardware.place(null);
        else if (cmd === 'show') return console.log(JSON.stringify(bridge.hardware.read()));
        else if (cmd === 'take' && arg && arg2) {
          const refused = bridge.hardware.take(arg.toUpperCase(), arg2);
          return console.log(refused ? `✗ ${refused}` : `✓ 手机柜 ${arg.toUpperCase()} 被 ${arg2.toUpperCase()} 占着`);
        } else if (cmd === 'free' && arg) return console.log(`✓ ${JSON.stringify(bridge.hardware.selectRelease(arg.toUpperCase(), null))}`);
        else if (cmd === 'phones') return console.log(JSON.stringify(bridge.hardware.selectList().filter((x) => x.uid)));
        else if (cmd === 'quit') {
          await bridge.close();
          process.exit(0);
        } else return console.log('不认识的命令');
        console.log(`✓ ${JSON.stringify(bridge.hardware.read())}`);
      });
      await new Promise(() => {});
      return true;
    }
    case 'taige-locker-bridge': {
      const { loadTaigeMappingFile, redactTaigeUrl, startTaigeLockerBridge } = await import('./devices/taige-v4-bridge');
      const taigeUrl = flag(args, 'taige-url') ?? process.env.TAIGE_SERVER_URL;
      const lidoId = flag(args, 'lido-id') ?? process.env.TAIGE_LIDO_ID;
      const token = flag(args, 'token') ?? process.env.LOCKER_BRIDGE_TOKEN;
      const localAddress = (flag(args, 'local-address') ?? process.env.TAIGE_LOCAL_ADDRESS ?? '').trim() || undefined;
      if (!taigeUrl || !lidoId)
        throw new Error(
          '用法：taige-locker-bridge --taige-url http://<泰格IP>:9001 --lido-id <商户号> --token <至少32位密钥> [--port 9300] [--host 0.0.0.0] [--local-address <本机内网IP>] [--yuzu-url <柚子地址>] [--mapping <映射JSON>] [--vip-space <VIP区号>] [--omit-space-code] [--omit-sex] [--qr-card] [--allow-codes A8060,9058]',
        );
      if (!token || token.length < 32) throw new Error('--token（或环境变量 LOCKER_BRIDGE_TOKEN）至少 32 个字符');
      const mappingFile = flag(args, 'mapping');
      const baseMapping = mappingFile ? loadTaigeMappingFile(mappingFile) : {};
      const allowCodesFlag = flag(args, 'allow-codes');
      const vipSpaceFlag = flag(args, 'vip-space');
      const mapping = {
        ...baseMapping,
        ...(vipSpaceFlag !== undefined ? { vipSpaceCode: vipSpaceFlag } : {}),
        ...(args.includes('--omit-space-code') ? { omitSpaceCode: true } : {}),
        ...(args.includes('--omit-sex') ? { omitSex: true } : {}),
        ...(args.includes('--qr-card') ? { passCardUidAsQrCode: true } : {}),
        ...(allowCodesFlag
          ? {
              allowedCodes: allowCodesFlag
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
            }
          : {}),
      };
      const callbackAllowIps = flag(args, 'callback-allow')
        ?.split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const bridge = await startTaigeLockerBridge({
        host: flag(args, 'host') ?? '127.0.0.1',
        port: Number(flag(args, 'port') ?? 9300),
        token,
        taigeUrl,
        lidoId,
        localAddress,
        yuzuUrl: flag(args, 'yuzu-url') ?? process.env.YUZU_BRIDGE_CALLBACK_URL,
        callbackAllowIps,
        mapping,
        logLevel: flag(args, 'log-level') ?? 'info',
      });
      console.log(`泰格 V4.0 衣柜柜锁桥已启动：${bridge.url} → ${redactTaigeUrl(taigeUrl)}（lidoId=${lidoId}${localAddress ? `，localAddress=${localAddress}` : ''}）`);
      console.log(`柚子 .env 配置：LOCKER_DRIVER=http、LOCKER_BRIDGE_URL=${bridge.url}、LOCKER_CAPABILITIES=open,sync`);
      const hb = await bridge.client.heartbeat().catch((e) => ({ ok: false, message: e instanceof Error ? e.message : String(e) }));
      console.log(hb.ok ? `✓ 心跳校验通过：${hb.message}` : `⚠ 泰格心跳暂未连通（桥已启动，连通后自动恢复）：${hb.message}`);
      await new Promise(() => {});
      return true;
    }
    case 'floorplan-convert': {
      const { FLOORPLAN_ROOM_LABELS } = await import('@shared/floorplans');
      const { spacesGeoJson } = await import('./floorplan/geojson');
      const { MAX_PDF_SCALE } = await import('./floorplan/read-pdf');
      const { startConversion } = await import('./floorplan/run');
      const { FLOORPLAN_TIMEOUT_MS } = await import('./modules/floorplans');
      const file = args[0];
      if (!file || file.startsWith('--')) throw new Error('用法：floorplan-convert <图纸.dwg|.dxf|.pdf> [--out 目录] [--scale 比例]');
      // PDF 的图纸比例 1:N：给了就按它换算（v0.7.19 起优先于图上的比例文字），没给按图上写的
      const scaleText = flag(args, 'scale');
      const pdfScale = scaleText === undefined ? undefined : Number(scaleText.trim().replace(/^1\s*[:：]\s*/, ''));
      if (pdfScale !== undefined && !(Number.isFinite(pdfScale) && pdfScale >= 1 && pdfScale <= MAX_PDF_SCALE)) {
        throw new Error(`--scale 是图纸比例 1:N 里的 N（1 到 ${MAX_PDF_SCALE}），例如 --scale 100`);
      }
      const out = flag(args, 'out') ?? `floorplan-${basename(file).replace(/\.[^.]+$/, '')}`;
      await mkdir(out, { recursive: true });
      const resultFile = join(out, 'worker-result.json');
      console.log(`转换中（单独的进程，DWG 大约要半分钟）：${file}`);
      const t0 = Date.now();
      const res = await startConversion(file, resultFile, FLOORPLAN_TIMEOUT_MS, { pdfScale }).done;
      await rm(resultFile, { force: true });
      if (!res.ok || !res.result) {
        const reason = res.error ?? '转换失败';
        throw new Error(/没有认出图纸比例/.test(reason) ? `${reason}（命令行加 --scale，例如 --scale 100 表示 1:100）` : reason);
      }
      const r = res.result;
      for (const f of r.floors) await writeFile(join(out, `${f.code}.svg`), f.svg);
      await writeFile(join(out, 'spaces.geojson'), JSON.stringify(spacesGeoJson(r.rooms, { converter: r.converter, file: basename(file) }), null, 1));
      // PDF 另写页数、换算比例与比例来源（main 定时测试报告建议：原来只打在屏幕上）
      await writeFile(join(out, 'report.json'), JSON.stringify({ ...r, ...(res.pdf ? { pdf: res.pdf } : {}), floors: r.floors.map((f) => ({ ...f, svg: undefined })) }, null, 1));
      console.log(
        `读图 ${((res.readMs ?? 0) / 1000).toFixed(1)} 秒，转换 ${(r.convertMs / 1000).toFixed(1)} 秒，共 ${((Date.now() - t0) / 1000).toFixed(1)} 秒；图元 ${r.source.entities} 个、图层 ${r.source.layers} 个`,
      );
      if (res.pdf) {
        const from = res.pdf.scaleFrom === 'text' ? '图上的比例文字' : '--scale';
        // 填的比例优先（v0.7.19）；与图上写的不同时提示
        const differ = res.pdf.scaleFrom === 'option' && res.pdf.textScale !== null && res.pdf.textScale !== res.pdf.scale ? `；图上写的是 1:${res.pdf.textScale}，按 --scale 换算` : '';
        console.log(`PDF ${res.pdf.pages} 页，按 1:${res.pdf.scale} 换算（${from}）${differ}`);
      }
      for (const f of r.floors) {
        const rooms = r.rooms.filter((x) => x.floor === f.code);
        const ok = rooms.filter((x) => x.status === 'ok').length;
        console.log(`  ${f.code}${f.title ? `（${f.title}）` : ''}：底图 ${(f.svgBytes / 1024).toFixed(0)} KB，编码 ${rooms.length} 个，配上轮廓 ${ok} 个`);
      }
      const ex = r.rooms.filter((x) => x.status !== 'ok');
      if (ex.length) console.log(`例外 ${ex.length} 个：${ex.map((x) => `${x.code}（${FLOORPLAN_ROOM_LABELS[x.status]}${x.with.length ? `：${x.with.join('、')}` : ''}）`).join('，')}`);
      for (const i of r.issues) console.log(`  · ${i.message}`);
      console.log(`已写到 ${out}/：每层 SVG、spaces.geojson、report.json`);
      return true;
    }
    case 'floorplan-sample': {
      const { floorplanSampleDxf, floorplanSamplePdf, FLOORPLAN_SAMPLE_EXPECTED } = await import('./demo/floorplan-sample');
      const file = args[0];
      if (!file) throw new Error('用法：floorplan-sample <文件.dxf|.pdf>');
      const pdf = /\.pdf$/i.test(file);
      await writeFile(file, pdf ? floorplanSamplePdf() : floorplanSampleDxf());
      console.log(
        `已写出 ${file}（合成样例${pdf ? ' PDF 版，1:100' : ''}：两层、${FLOORPLAN_SAMPLE_EXPECTED.rooms} 个编码，预期结果见 src/server/demo/floorplan-expected.json${pdf ? ' 的 pdf' : ''}）`,
      );
      return true;
    }
    case 'verify-blobs': {
      const { resolveInstance } = await import('./config');
      const { verifyBackupBlobs } = await import('./ops/backup-blobs');
      const file = args.find((a) => !a.startsWith('--'));
      if (!file) throw new Error('用法：verify-blobs <备份文件.dump> [--allow-online] [--check-dest]');
      const allowOnline = args.includes('--allow-online');
      const checkDest = args.includes('--check-dest');
      const rawEnv = process.env.APP_ENV?.trim();
      const appEnv: AppEnv = rawEnv === 'production' || rawEnv === 'trial' ? rawEnv : 'development';
      const blobDir = process.env.YUZU_BLOB_DIR?.trim() ? resolve(process.env.YUZU_BLOB_DIR.trim()) : null;
      const instance = resolveInstance(appEnv, process.env.YUZU_INSTANCE);
      const localCfg = { blobDir, instance };
      const result = await verifyBackupBlobs(file, {
        allowOnlineConfig: allowOnline ? localCfg : null,
        checkDestConfig: checkDest ? localCfg : null,
      });
      for (const line of result.lines) console.log(line);
      if (!result.ok) process.exitCode = 1;
      return true;
    }
    case 'blob-offsite-check':
    case 'blob-offsite-push':
    case 'blob-offsite-pull': {
      const { loadConfig, resolveInstance } = await import('./config');
      const { createSql } = await import('./db');
      const { backupDirFromEnv } = await import('./ops/backup');
      const { checkOffsiteStore, loadAgeIdentities, loadOffsiteStoreFromEnv, pullOffsiteBlobs, pushOffsiteBlobs } = await import('./ops/blob-offsite');
      try {
        process.loadEnvFile?.('.env');
      } catch {
        /* 宿主机无 .env 时直接读已有环境变量 */
      }
      const rawEnv = process.env.APP_ENV?.trim();
      const appEnv: AppEnv = rawEnv === 'production' || rawEnv === 'trial' || rawEnv === 'test' ? rawEnv : 'development';
      const simDir = flag(args, 'sim-dir');

      if (command === 'blob-offsite-check') {
        const loaded = loadOffsiteStoreFromEnv(process.env, { appEnv, requireRecipients: true, simDir });
        const identityFile = flag(args, 'identity-file');
        const hasIdentity = Boolean(identityFile || process.env.AGE_IDENTITY_FILE?.trim() || process.env.AGE_IDENTITY?.trim());
        const identities = hasIdentity ? await loadAgeIdentities({ identityFile }) : undefined;
        const result = await checkOffsiteStore({
          store: loaded.store,
          recipients: loaded.recipients!,
          identities,
          probe: args.includes('--probe'),
        });
        for (const line of result.lines) console.log(line);
        if (!result.ok) process.exitCode = 1;
        return true;
      }

      if (command === 'blob-offsite-push') {
        const loaded = loadOffsiteStoreFromEnv(process.env, { appEnv, requireRecipients: true, simDir });
        const manifestPath = flag(args, 'manifest');
        const backupDir = flag(args, 'backup-dir') ?? (manifestPath ? undefined : backupDirFromEnv());
        const allowOnline = args.includes('--allow-online');
        const blobDir = process.env.YUZU_BLOB_DIR?.trim() ? resolve(process.env.YUZU_BLOB_DIR.trim()) : null;
        const instance = resolveInstance(appEnv, process.env.YUZU_INSTANCE);
        const stateDirFlag = flag(args, 'state-dir');
        const result = await pushOffsiteBlobs({
          store: loaded.store,
          recipients: loaded.recipients!,
          manifestPath,
          backupDir,
          onlineConfig: allowOnline ? { blobDir, instance } : null,
          stateDir: args.includes('--no-state') ? null : stateDirFlag,
          includeDumps: args.includes('--include-dumps') || loaded.includeBackups,
          includeHourly: args.includes('--include-hourly'),
          dryRun: args.includes('--dry-run'),
        });
        for (const line of result.lines) console.log(line);
        if (!result.ok) process.exitCode = 1;
        return true;
      }

      // blob-offsite-pull
      const manifestPath = flag(args, 'manifest');
      const backupName = flag(args, 'backup');
      if (!manifestPath && !backupName) {
        throw new Error(
          '用法：blob-offsite-pull (--manifest <清单.blobs.json|.age> | --backup <yuzu-*.dump>) [--identity-file <私钥文件>] [--dest <专用卷> | --to-backup-dir <目录> [--with-dump] | --verify-only] [--sim-dir <目录>] [--check-db]',
        );
      }
      const loaded = loadOffsiteStoreFromEnv(process.env, { appEnv, requireRecipients: false, simDir });
      const identities = await loadAgeIdentities({ identityFile: flag(args, 'identity-file') });
      const destFlag = flag(args, 'dest');
      const blobDir = destFlag ? resolve(destFlag) : process.env.YUZU_BLOB_DIR?.trim() ? resolve(process.env.YUZU_BLOB_DIR.trim()) : null;
      const instance = resolveInstance(appEnv, process.env.YUZU_INSTANCE);
      const checkDb = args.includes('--check-db');
      const dbSql = checkDb ? createSql(loadConfig().databaseUrl, { max: 1 }) : null;
      try {
        const result = await pullOffsiteBlobs({
          store: loaded.store,
          identities,
          manifestPath,
          backupName,
          verifyOnly: args.includes('--verify-only'),
          toBackupDir: flag(args, 'to-backup-dir'),
          withDump: args.includes('--with-dump'),
          destConfig: { blobDir, instance },
          sql: dbSql,
        });
        for (const line of result.lines) console.log(line);
        if (!result.ok) process.exitCode = 1;
      } finally {
        await dbSql?.end({ timeout: 5 });
      }
      return true;
    }
    default:
      return false;
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  // 不论是否同时问用法，都先拒绝明文参数。错误信息不回显传入的值。
  if (command?.startsWith('blob-offsite-') && args.some((arg) => arg === '--identity' || arg.startsWith('--identity='))) {
    throw new Error('禁止通过命令行明文传入私钥（--identity）；请改用 --identity-file <私钥文件> 或 AGE_IDENTITY_FILE 环境变量');
  }
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    console.log(usage(args[0]));
    return;
  }
  if (args.includes('--help') || args.includes('-h')) {
    console.log(usage(command));
    return;
  }
  applyServerNetTuning();
  if (await offlineCommand(command, args)) return;
  const { runDatabaseCommand } = await import('./cli/database');
  await runDatabaseCommand(command, args);
}

main().catch((error) => {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
