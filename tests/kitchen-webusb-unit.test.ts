import { describe, expect, it } from 'vitest';
import { isWebUsbPrinter } from '../src/shared/devices';
import {
  defaultWebUsbPrinterName,
  EPSON_USB_VID,
  formatUsbHex,
  matchSavedWebUsbDevice,
  pickWebUsbBulkEndpoint,
  splitWebUsbChunks,
  USB_PRINTER_CLASS,
  type UsbConfigurationLike,
} from '../src/shared/kitchen-webusb';

describe('kitchen-webusb shared pure helpers', () => {
  it('detects WebUSB printers accurately via isWebUsbPrinter', () => {
    expect(isWebUsbPrinter({ kind: 'printer', connection: 'none', options: { webusb: true } })).toBe(true);
    expect(isWebUsbPrinter({ kind: 'printer', connection: 'network', options: { webusb: true } })).toBe(false);
    expect(isWebUsbPrinter({ kind: 'printer', connection: 'none', options: {} })).toBe(false);
    expect(isWebUsbPrinter({ kind: 'terminal', connection: 'none', options: { webusb: true } })).toBe(false);
    expect(isWebUsbPrinter(null)).toBe(false);
  });

  it('prefers USB Printer Class 0x07 bulk OUT endpoint and falls back to vendor-specific 0xFF (Epson TM-T83III)', () => {
    const vendorOnlyCfg: UsbConfigurationLike[] = [
      {
        configurationValue: 1,
        interfaces: [
          {
            interfaceNumber: 0,
            alternates: [
              {
                alternateSetting: 0,
                interfaceClass: 0xff,
                endpoints: [
                  { endpointNumber: 2, direction: 'in', type: 'bulk', packetSize: 64 },
                  { endpointNumber: 1, direction: 'out', type: 'bulk', packetSize: 512 },
                ],
              },
            ],
          },
        ],
      },
    ];
    expect(pickWebUsbBulkEndpoint(vendorOnlyCfg)).toEqual({
      configurationValue: 1,
      interfaceNumber: 0,
      alternateSetting: 0,
      endpointNumber: 1,
      packetSize: 512,
    });

    const mixedCfg: UsbConfigurationLike[] = [
      {
        configurationValue: 1,
        interfaces: [
          {
            interfaceNumber: 0,
            alternates: [{ alternateSetting: 0, interfaceClass: 0xff, endpoints: [{ endpointNumber: 1, direction: 'out', type: 'bulk' }] }],
          },
          {
            interfaceNumber: 1,
            alternates: [{ alternateSetting: 0, interfaceClass: USB_PRINTER_CLASS, endpoints: [{ endpointNumber: 3, direction: 'out', type: 'bulk', packetSize: 64 }] }],
          },
        ],
      },
    ];
    expect(pickWebUsbBulkEndpoint(mixedCfg)?.interfaceNumber).toBe(1);
    expect(pickWebUsbBulkEndpoint(mixedCfg)?.endpointNumber).toBe(3);
  });

  it('matches saved USB devices strictly by serialNumber first and rejects serial mismatches', () => {
    const d1 = { vendorId: EPSON_USB_VID, productId: 0x0e28, serialNumber: 'X5ZF015772' };
    const d2 = { vendorId: EPSON_USB_VID, productId: 0x0e28, serialNumber: 'X5ZF015799' };
    expect(matchSavedWebUsbDevice([d1, d2], { vendorId: EPSON_USB_VID, productId: 0x0e28, serialNumber: 'X5ZF015799' })).toBe(d2);
    // Saved serial COFFEE with only MILKTEA connected must return null instead of routing tickets to the wrong printer
    expect(matchSavedWebUsbDevice([d2], { vendorId: EPSON_USB_VID, productId: 0x0e28, serialNumber: 'X5ZF015772' })).toBeNull();
    // Two identical models without serial saved: refuse ambiguous auto-pick
    expect(matchSavedWebUsbDevice([d1, d2], { vendorId: EPSON_USB_VID, productId: 0x0e28, serialNumber: null })).toBeNull();
    // Single connected printer without serial saved: safe to auto-reconnect
    const noSerial = { vendorId: EPSON_USB_VID, productId: 0x0e28, serialNumber: '' };
    expect(matchSavedWebUsbDevice([noSerial], { vendorId: EPSON_USB_VID, productId: 0x0e28, serialNumber: null })).toBe(noSerial);
  });

  it('splits payloads into bounded chunks and formats USB hex & default names', () => {
    const payload = new Uint8Array(9000);
    payload.fill(0x41);
    const chunks = splitWebUsbChunks(payload, 4096);
    expect(chunks.map((c) => c.byteLength)).toEqual([4096, 4096, 808]);
    expect(formatUsbHex(EPSON_USB_VID, 4)).toBe('0x04B8');
    expect(defaultWebUsbPrinterName(['水吧-咖啡'], false)).toBe('水吧-咖啡 USB 出单机');
    expect(defaultWebUsbPrinterName([], true)).toBe('水吧果吧总单 USB 出单机');
  });
});
