/**
 * Better USB/serial port listing than EspruinoTools' "Node Serial" transport:
 *  - USB vendor/product IDs are hex strings ("1a86") but espruino 0.1.58 parses them as decimal
 *    (giving 0x0001), so chips couldn't be recognised,
 *  - on macOS a CH340/CH9102 shows up twice when both Apple's built-in driver
 *    (/dev/tty.usbserial-141240) and WCH's own driver (/dev/tty.wchusbserial141240) are loaded,
 *  - Bluetooth Classic tty ports (headsets, "Bluetooth-Incoming-Port") are flagged as
 *    unimportant so they can be listed separately.
 */

export interface SerialPortInfo {
  path: string;
  manufacturer?: string;
  serialNumber?: string;
  pnpId?: string;
  locationId?: string;
  vendorId?: string;
  productId?: string;
}

/** USB vendor IDs of common USB-serial chips on Espruino / ESP32 boards */
export const KNOWN_USB_VENDORS: Record<number, string> = {
  0x1a86: 'CH340/CH9102 USB serial',
  0x10c4: 'CP210x USB serial',
  0x0403: 'FTDI USB serial',
  0x303a: 'Espressif USB (ESP32-S2/S3/C3/C6/P4)',
  0x0483: 'Espruino board',
  0x1915: 'Nordic nRF52',
  0x2341: 'Arduino',
  0x239a: 'Adafruit',
  0x2e8a: 'Raspberry Pi (RP2040)',
};

function hexId(id?: string): number | undefined {
  if (!id) return undefined;
  const n = parseInt(id.replace(/^0x/i, ''), 16);
  return Number.isFinite(n) ? n : undefined;
}

/** Digits at the end of a macOS/Linux device path, e.g. 141240 for /dev/tty.usbserial-141240 */
function pathLocation(path: string) {
  return /(\d{3,})$/.exec(path)?.[1];
}

/** Lower is better: prefer the OS's own driver and the call-out device */
function pathPreference(path: string) {
  let score = 0;
  if (/wchusbserial/i.test(path)) score += 2; // vendor driver - Apple's built-in one is preferred
  if (/\/dev\/cu\./.test(path)) score -= 1;
  return score;
}

export function toEspruinoPorts(list: SerialPortInfo[], platform = process.platform): EspruinoPort[] {
  const groups = new Map<string, { port: EspruinoPort & { altPaths?: string[] }, pref: number }>();

  for (const p of list) {
    // Linux lists a ttySx for every legacy UART
    if (platform === 'linux' && /^\/dev\/ttyS\d*$/.test(p.path)) continue;

    const vid = hexId(p.vendorId);
    const pid = hexId(p.productId);
    const isUsb = vid !== undefined && pid !== undefined;

    const port: EspruinoPort & { altPaths?: string[] } = {
      path: p.path,
      description: (isUsb && KNOWN_USB_VENDORS[vid!]) || p.manufacturer || '',
      ...(isUsb ? { usb: [vid!, pid!] as [number, number] } : { unimportant: true }),
    };
    if (isUsb && vid === 0x0483 && pid === 0x5740) port.description = 'Espruino board';

    const key = isUsb
      ? `${vid}:${pid}:${p.serialNumber || p.locationId || pathLocation(p.path) || p.path}`
      : p.path;
    const pref = pathPreference(p.path);
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, { port, pref });
    } else if (pref < existing.pref) {
      port.altPaths = [existing.port.path, ...(existing.port.altPaths ?? [])];
      groups.set(key, { port, pref });
    } else {
      existing.port.altPaths = [...(existing.port.altPaths ?? []), p.path];
    }
  }
  return [...groups.values()].map(g => g.port);
}

/** Replace the getPorts of EspruinoTools' "Node Serial" transport (open/write/close stay as they are) */
export function improveSerialPortListing(log: (msg: string) => void = console.log) {
  const device = Espruino.Core.Serial.devices.find(d => d.name === 'Node Serial');
  if (!device) {
    log("Espruino: no 'Node Serial' transport - USB serial is unavailable (is the 'serialport' module installed?)");
    return;
  }
  let SerialPort: { list(): Promise<SerialPortInfo[]> };
  try {
    SerialPort = require('serialport').SerialPort;
  } catch (e) {
    log(`Espruino: could not load 'serialport': ${e}`);
    return;
  }
  device.getPorts = (callback) => {
    SerialPort.list()
      .then(list => callback(toEspruinoPorts(list ?? []), true))
      .catch(err => {
        log(`Espruino: serialport list failed: ${err}`);
        callback([], true);
      });
  };
}
