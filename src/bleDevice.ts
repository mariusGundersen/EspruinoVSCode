/**
 * Bluetooth LE transport (Nordic UART service) using @abandonware/noble.
 *
 * Replaces EspruinoTools' "Noble Bluetooth LE" transport, which
 *  - identifies devices by MAC address - macOS (CoreBluetooth) never reveals it, so every
 *    device got the same empty path,
 *  - only lists devices whose name it recognises (Puck.js, Bangle.js...) or that advertise UART,
 *  - falls back to the long-dead `noble` package (needs xpc-connection, broken on current macOS).
 */

const NUS_SERVICE = '6e400001b5a3f393e0a9e50e24dcca9e';
const NUS_TX = '6e400002b5a3f393e0a9e50e24dcca9e'; // we write here
const NUS_RX = '6e400003b5a3f393e0a9e50e24dcca9e'; // Espruino notifies here

const DEVICE_NAME = 'VSCode Bluetooth LE';
/** Forget devices that haven't advertised for this long */
const SEEN_TIMEOUT = 15_000;
/** Stop scanning when nobody asked for the device list for this long */
const SCAN_IDLE_TIMEOUT = 6_000;
const CONNECT_TIMEOUT = 15_000;

/** Names of Espruino boards / firmware defaults */
const ESPRUINO_NAMES: [RegExp, string][] = [
  [/^Puck\.js/i, 'Puck.js'],
  [/^Pixl\.js/i, 'Pixl.js'],
  [/^Bangle\.js|^Bangle/i, 'Bangle.js'],
  [/^Jolt\.js/i, 'Jolt.js'],
  [/^MDBT42Q/i, 'MDBT42Q'],
  [/^Espruino/i, 'Espruino'],
  [/^RuuviTag/i, 'RuuviTag'],
  [/^Thingy/i, 'Thingy:52'],
  [/^Smartibot/i, 'Smartibot'],
  [/^iTracker/i, 'iTracker'],
  [/^DSD TECH/i, 'DSD TECH'],
];

export interface BleDeviceInfo {
  id: string;
  path: string;
  name?: string;
  rssi: number;
  lastSeen: number;
  hasUart: boolean;
  /** Board family recognised from the name, e.g. 'Puck.js' */
  kind?: string;
  connectable: boolean;
}

export type BleStatus =
  | { state: 'unavailable', reason: string }
  | { state: 'starting' }
  | { state: 'poweredOff' }
  | { state: 'unauthorized' }
  | { state: 'ready' };

type Noble = any;
type Peripheral = any;
type Characteristic = any;

let noble: Noble | undefined;
let loadError: string | undefined;
let status: BleStatus = { state: 'starting' };
const seen = new Map<string, { info: BleDeviceInfo, peripheral: Peripheral }>();
let scanning = false;
let scanIdleTimer: NodeJS.Timeout | undefined;
let connectedPeripheral: Peripheral | undefined;
let txCharacteristic: Characteristic | undefined;

export function getBleStatus(): BleStatus {
  return status;
}

export function bleStatusText(s: BleStatus = status): string | undefined {
  switch (s.state) {
    case 'unavailable': return `Bluetooth LE unavailable - ${s.reason}`;
    case 'starting': return 'Bluetooth LE starting...';
    case 'poweredOff': return 'Bluetooth is switched off';
    case 'unauthorized': return 'VS Code is not allowed to use Bluetooth (System Settings → Privacy & Security → Bluetooth)';
    case 'ready': return undefined;
  }
}

export function recognise(name?: string): string | undefined {
  if (!name) return undefined;
  for (const [re, kind] of ESPRUINO_NAMES) if (re.test(name)) return kind;
  return undefined;
}

/** Path used for a peripheral: MAC address where the OS gives one, else noble's id (macOS UUID) */
export function blePath(p: { id: string, address?: string }) {
  const addr = (p.address ?? '').trim();
  return addr && addr !== 'unknown' ? addr : p.id;
}

function loadNoble(log: (msg: string) => void): Noble | undefined {
  if (noble || loadError) return noble;
  try {
    // Windows: noble-winrt if installed, it works without WinUSB drivers
    if (process.platform === 'win32') {
      try { noble = require('noble-winrt'); } catch { /* fall through */ }
    }
    noble ??= require('@abandonware/noble');
  } catch (e: any) {
    loadError = e?.code === 'MODULE_NOT_FOUND'
      ? "the '@abandonware/noble' module is not installed (run: npm install @abandonware/noble)"
      : `could not load '@abandonware/noble': ${e?.message ?? e}`;
    status = { state: 'unavailable', reason: loadError };
    log(`Espruino: ${loadError}`);
    return undefined;
  }

  const onState = (state: string) => {
    log(`Espruino: Bluetooth state ${state}`);
    switch (state) {
      case 'poweredOn': status = { state: 'ready' }; if (scanIdleTimer) startScan(log); break;
      case 'poweredOff': status = { state: 'poweredOff' }; scanning = false; break;
      case 'unauthorized': status = { state: 'unauthorized' }; break;
      case 'unsupported': status = { state: 'unavailable', reason: 'no Bluetooth LE adapter found' }; break;
      default: status = { state: 'starting' };
    }
  };
  noble.on('stateChange', onState);
  if (noble.state && noble.state !== 'unknown') onState(noble.state);

  noble.on('discover', (p: Peripheral) => {
    const adv = p.advertisement ?? {};
    const name: string | undefined = adv.localName || undefined;
    const uuids: string[] = (adv.serviceUuids ?? []).map((u: string) => u.replace(/-/g, '').toLowerCase());
    const prev = seen.get(p.id)?.info;
    const info: BleDeviceInfo = {
      id: p.id,
      path: blePath(p),
      name: name ?? prev?.name,
      rssi: typeof p.rssi === 'number' && p.rssi < 0 ? p.rssi : (prev?.rssi ?? -100),
      lastSeen: Date.now(),
      hasUart: uuids.includes(NUS_SERVICE) || !!prev?.hasUart,
      kind: recognise(name ?? prev?.name),
      connectable: p.connectable !== false,
    };
    seen.set(p.id, { info, peripheral: p });
  });
  noble.on('scanStop', () => { scanning = false; });
  return noble;
}

function startScan(log: (msg: string) => void) {
  if (!noble || status.state !== 'ready' || scanning || connectedPeripheral) return;
  scanning = true;
  // allowDuplicates so RSSI keeps updating while the picker is open
  Promise.resolve(noble.startScanningAsync ? noble.startScanningAsync([], true) : noble.startScanning([], true))
    .catch((e: unknown) => { scanning = false; log(`Espruino: BLE scan failed: ${e}`); });
}

function stopScan() {
  if (!noble || !scanning) return;
  scanning = false;
  try { noble.stopScanning(); } catch { /* ignore */ }
}

/** Devices seen recently, Espruino-capable ones first, then by signal strength */
export function getSeenBleDevices(): BleDeviceInfo[] {
  const now = Date.now();
  for (const [id, { info }] of seen) if (now - info.lastSeen > SEEN_TIMEOUT) seen.delete(id);
  return [...seen.values()].map(s => s.info).sort((a, b) =>
    Number(b.hasUart || !!b.kind) - Number(a.hasUart || !!a.kind) || b.rssi - a.rssi);
}

export function registerBleDevice(log: (msg: string) => void = console.log) {
  let rxCharacteristic: Characteristic | undefined;
  let closing = false;

  const getPorts = (callback: (ports: EspruinoPort[] | undefined, instantPorts: boolean) => void) => {
    if (!loadNoble(log)) return callback([], true);
    // keep scanning while someone is looking at the list
    if (scanIdleTimer) clearTimeout(scanIdleTimer);
    scanIdleTimer = setTimeout(() => { scanIdleTimer = undefined; stopScan(); }, SCAN_IDLE_TIMEOUT);
    startScan(log);

    const ports = getSeenBleDevices()
      .filter(d => d.connectable && (d.name || d.hasUart))
      .map(d => ({
        path: d.path,
        description: d.name ?? d.path,
        type: 'bluetooth' as const,
        rssi: d.rssi,
        hasUart: d.hasUart,
        kind: d.kind,
        unimportant: !(d.hasUart || d.kind),
      }));
    callback(ports, status.state === 'unavailable' /* keep polling unless BLE is impossible */);
  };

  const open = async (
    path: string,
    openCallback: (info?: EspruinoSerialConnectInfo) => void,
    receiveCallback: (data: ArrayBuffer) => void,
    disconnectCallback: (info?: EspruinoSerialConnectInfo) => void,
  ) => {
    const entry = [...seen.values()].find(s => s.info.path === path || s.info.id === path);
    if (!entry) {
      disconnectCallback({ error: `Bluetooth device ${path} not found - is it still advertising (and not connected to something else)?` });
      return;
    }
    const p = entry.peripheral;
    const name = entry.info.name ?? path;
    stopScan();
    closing = false;
    let opened = false;
    let finished = false;
    const finish = (info?: EspruinoSerialConnectInfo) => {
      if (finished) return;
      finished = true;
      connectedPeripheral = undefined;
      txCharacteristic = undefined;
      rxCharacteristic = undefined;
      disconnectCallback(info);
    };

    p.once('disconnect', () => {
      log(`Espruino: BLE ${name} disconnected`);
      finish(opened || closing ? undefined : { error: `${name} disconnected while connecting` });
    });

    const timeout = setTimeout(() => {
      if (!opened) {
        log(`Espruino: BLE connect to ${name} timed out`);
        try { p.disconnect(); } catch { /* ignore */ }
        finish({ error: `Connecting to ${name} timed out - move closer, or disconnect it from other apps/phones` });
      }
    }, CONNECT_TIMEOUT);

    try {
      connectedPeripheral = p;
      await p.connectAsync();
      const { characteristics } = await p.discoverSomeServicesAndCharacteristicsAsync([NUS_SERVICE], [NUS_TX, NUS_RX]);
      txCharacteristic = characteristics.find((c: Characteristic) => c.uuid === NUS_TX);
      rxCharacteristic = characteristics.find((c: Characteristic) => c.uuid === NUS_RX);
      if (!txCharacteristic || !rxCharacteristic) {
        throw new Error(`${name} has no Nordic UART service - is it running Espruino with the console on Bluetooth?`);
      }
      rxCharacteristic.on('data', (data: Buffer) => {
        receiveCallback(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
      });
      await rxCharacteristic.subscribeAsync();
      clearTimeout(timeout);
      if (finished) return;
      opened = true;
      log(`Espruino: BLE connected to ${name}`);
      openCallback({ portName: path });
    } catch (e: any) {
      clearTimeout(timeout);
      log(`Espruino: BLE connect to ${name} failed: ${e?.message ?? e}`);
      try { await p.disconnectAsync(); } catch { /* ignore */ }
      finish({ error: e?.message ?? String(e) });
    }
  };

  const write = (data: string, callback?: () => void) => {
    const tx = txCharacteristic;
    if (!tx) { callback?.(); return; }
    const buf = Buffer.from(data, 'latin1');
    // write without response is much faster; fall back to with-response if not supported
    const withoutResponse = (tx.properties ?? []).includes('writeWithoutResponse');
    Promise.resolve(tx.writeAsync(buf, withoutResponse))
      .catch((e: unknown) => log(`Espruino: BLE write failed: ${e}`))
      .finally(() => callback?.());
  };

  const close = () => {
    closing = true;
    const p = connectedPeripheral;
    if (p) {
      try { p.disconnect(); } catch { /* ignore */ }
    }
  };

  const devices = Espruino.Core.Serial.devices;
  for (let i = devices.length - 1; i >= 0; i--) {
    if (['Noble Bluetooth LE', DEVICE_NAME].includes(devices[i].name)) devices.splice(i, 1);
  }
  // Without this, EspruinoTools' Web Bluetooth would also try to scan
  (Espruino.Core.Serial as any).NO_WEB_BLUETOOTH = true;
  devices.push({
    name: DEVICE_NAME,
    getPorts,
    open: (path, oc, rc, dc) => { void open(path, oc, rc, dc); },
    write,
    close,
    // Espruino's default BLE MTU leaves 20 bytes per packet
    maxWriteLength: 20,
  });

  // Try to load straight away so the status is known when the picker opens
  loadNoble(log);

  return {
    dispose() {
      close();
      stopScan();
      if (scanIdleTimer) clearTimeout(scanIdleTimer);
      const i = devices.findIndex(d => d.name === DEVICE_NAME);
      if (i >= 0) devices.splice(i, 1);
    }
  };
}

/** For tests */
export function __resetBleForTests() {
  noble = undefined;
  loadError = undefined;
  status = { state: 'starting' };
  seen.clear();
  scanning = false;
  connectedPeripheral = undefined;
  txCharacteristic = undefined;
}
