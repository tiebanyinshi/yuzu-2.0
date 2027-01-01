// 仅在用户点「连接」时申请权限。按 USB 序列号找回同一台机器，不借用浏览器以前授权过的其他设备。
const epson = 0x04b8;
const key = 'yuzu.print.epson.v1';
export const columnOptions = [42, 48] as const;

interface UsbAlternate {
  alternateSetting: number;
  interfaceClass: number;
  endpoints: { type: string; direction: string; endpointNumber: number; packetSize: number }[];
}
interface UsbConfig {
  configurationValue: number;
  interfaces: { interfaceNumber: number; alternates: UsbAlternate[] }[];
}
interface Printer {
  vendorId: number;
  productId: number;
  productName?: string;
  serialNumber?: string;
  configurations: UsbConfig[];
  configuration: UsbConfig | null;
  open(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(index: number): Promise<void>;
  selectAlternateInterface(index: number, setting: number): Promise<void>;
  transferOut(endpoint: number, bytes: Uint8Array): Promise<{ status: string; bytesWritten: number }>;
  transferIn(endpoint: number, length: number): Promise<{ status: string; data?: DataView }>;
  close(): Promise<void>;
}
interface Usb {
  requestDevice(options: { filters: { vendorId: number }[] }): Promise<Printer>;
  getDevices(): Promise<Printer[]>;
}

export function androidUsb() {
  if (typeof window === 'undefined' || !window.isSecureContext || window.location.protocol !== 'https:') return null;
  const browser = navigator as Navigator & { userAgentData?: { platform: string }; usb?: Usb };
  if (!/\bAndroid\b/i.test(browser.userAgentData?.platform || browser.userAgent)) return null;
  const usb = browser.usb;
  return usb && typeof usb.requestDevice === 'function' && typeof usb.getDevices === 'function' ? usb : null;
}

interface Binding {
  productId: number;
  name: string;
  serial: string;
  columns: number;
}
export function boundPrinter(): Binding | null {
  if (!androidUsb()) return null;
  try {
    const b = JSON.parse(localStorage.getItem(key) ?? 'null');
    return b && Number.isInteger(b.productId) && typeof b.serial === 'string' && b.serial && typeof b.name === 'string' && columnOptions.includes(b.columns) ? b : null;
  } catch {
    return null;
  }
}

class PrintError extends Error {}

export function savePrinter(binding: Binding | null) {
  try {
    if (binding) localStorage.setItem(key, JSON.stringify(binding));
    else localStorage.removeItem(key);
    if (localStorage.getItem(key) !== (binding ? JSON.stringify(binding) : null)) throw new Error();
  } catch {
    throw new PrintError('本机无法保存设置，请允许浏览器保存网站数据后再试');
  }
}

async function timed<T>(operation: Promise<T>, ms = 5000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new PrintError('打印机响应超时，请检查连接和纸卷，确认是否出纸后再补打')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function ports(device: Printer) {
  for (const config of device.configurations) {
    for (const iface of config.interfaces) {
      for (const alt of iface.alternates) {
        // Epson TM-T82III 可设置为打印机类或厂商自定义类。
        if (alt.interfaceClass !== 7 && alt.interfaceClass !== 255) continue;
        const bulk = alt.endpoints.filter((e) => e.type === 'bulk');
        const out = bulk.find((e) => e.direction === 'out');
        if (out) return { config: config.configurationValue, index: iface.interfaceNumber, setting: alt.alternateSetting, out: out.endpointNumber, input: bulk.find((e) => e.direction === 'in') };
      }
    }
  }
  throw new PrintError('没有找到打印接口，请选择爱普生 USB 小票机');
}

async function write(device: Printer, endpoint: number, bytes: Uint8Array) {
  const result = await timed(device.transferOut(endpoint, bytes));
  if (result.status !== 'ok' || result.bytesWritten !== bytes.length) throw new PrintError('小票发送不完整，请检查纸卷和 USB 线，确认是否出纸后再补打');
}

async function checkPaper(device: Printer, port: ReturnType<typeof ports>) {
  if (!port.input) return;
  // DLE EOT 4。只看纸尽位，纸快用完仍允许打印。
  await write(device, port.out, Uint8Array.of(0x10, 0x04, 4));
  const reply = await timed(device.transferIn(port.input.endpointNumber, port.input.packetSize), 2500);
  const status = reply.data?.byteLength ? reply.data.getUint8(0) : 0;
  if (reply.status !== 'ok' || (status & 0x93) !== 0x12) throw new PrintError('无法读取打印机状态，请检查电源、纸卷和上盖');
  if ((status & 0x60) === 0x60) throw new PrintError('打印机缺纸，请装好纸卷、合上上盖后再打印');
}

async function connect(device: Printer, job?: { binding: Binding; bytes: Uint8Array }) {
  const port = ports(device);
  try {
    // Android 系统可能在 open 时要求 Chrome 访问 USB。只在绑定或实际打印时占用接口。
    await device.open();
    if (device.configuration?.configurationValue !== port.config) await timed(device.selectConfiguration(port.config));
    await timed(device.claimInterface(port.index));
    if (port.setting) await timed(device.selectAlternateInterface(port.index, port.setting));
    if (!job) return;
    await checkPaper(device, port);
    if (boundPrinter()?.serial !== job.binding.serial) throw new PrintError('本机绑定已变更，请重新打开小票');
    for (let i = 0; i < job.bytes.length; i += 4096) {
      await write(device, port.out, job.bytes.subarray(i, i + 4096));
    }
  } catch (error) {
    if (error instanceof PrintError) throw error;
    throw new PrintError('打印机已断开、被占用或未获授权，请检查 USB 线和 Chrome 权限，核对出纸后再补打');
  } finally {
    // close 同时释放 claim 和挂起的读取，避免设置页占住新开的打印窗口。
    await timed(device.close(), 1500).catch(() => {});
  }
}

export async function bindPrinter() {
  const usb = androidUsb();
  if (!usb) throw new PrintError('请用安卓 Chrome 打开 HTTPS 门店网页');
  const device = await usb.requestDevice({ filters: [{ vendorId: epson }] }).catch(() => {
    throw new PrintError('未选择打印机或授权已取消');
  });
  if (device.vendorId !== epson || !device.serialNumber) throw new PrintError('请连接带 USB 序列号的爱普生小票机');
  await connect(device);
  const binding = { productId: device.productId, name: device.productName || 'EPSON 小票机', serial: device.serialNumber, columns: 48 };
  savePrinter(binding);
  return binding;
}

export async function reconnect(binding: Binding) {
  const usb = androidUsb();
  if (!usb) return null;
  const devices = await timed(usb.getDevices()).catch(() => []);
  return devices.find((d) => d.vendorId === epson && d.productId === binding.productId && d.serialNumber === binding.serial) ?? null;
}

export async function sendWebUsb(binding: Binding, bytes: Uint8Array) {
  const send = async () => {
    const device = await reconnect(binding);
    if (!device) throw new PrintError('打印机已断开或授权失效，请检查 USB 线，必要时到「本机打印」重新连接');
    await connect(device, { binding, bytes });
  };
  if (!navigator.locks) return send();
  await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
    if (!lock) throw new PrintError('另一张小票正在打印，请稍后再试');
    await send();
  });
}
