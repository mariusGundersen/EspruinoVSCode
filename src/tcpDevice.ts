import * as net from 'net';
import { ConfigurationTarget, workspace } from 'vscode';
import { describeSocketError, parseTcpAddress, TcpAddress } from './tcpAddress';

/**
 * TCP/IP transport for Espruino (e.g. the ESP32/ESP8266 telnet console on port 23).
 *
 * Replaces the "Node Socket" device that ships with EspruinoTools, which
 *  - never reports a failed connect (ECONNREFUSED, unreachable host...), so connecting
 *    hangs until the timeout and Serial.isConnected() stays true afterwards,
 *  - only listens for 'end', so a dropped Wi-Fi link or rebooting board (ECONNRESET)
 *    is never reported as a disconnect,
 *  - writes strings as UTF-8, which corrupts bytes >= 0x80 (pretokenised code,
 *    non-ASCII characters, binary Storage uploads),
 *  - has no keep-alive and leaves Nagle's algorithm on, which makes the REPL laggy.
 */

const DEVICE_NAME = 'VSCode TCP/IP';

function tcpConfig() {
  const c = workspace.getConfiguration('espruinovscode.tcp');
  return {
    hosts: c.get<string[]>('hosts', []),
    connectTimeout: Math.max(1000, c.get<number>('connectTimeout', 5000)),
    keepAliveInterval: Math.max(0, c.get<number>('keepAliveInterval', 5000)),
  };
}

/** Saved addresses, normalised and de-duplicated */
export function getSavedTcpAddresses(): TcpAddress[] {
  const seen = new Set<string>();
  const result: TcpAddress[] = [];
  for (const entry of tcpConfig().hosts) {
    const addr = parseTcpAddress(entry);
    if (addr && !seen.has(addr.path)) {
      seen.add(addr.path);
      result.push(addr);
    }
  }
  return result;
}

export async function saveTcpAddress(addr: TcpAddress) {
  const existing = getSavedTcpAddresses();
  if (existing.some(a => a.path === addr.path)) return;
  await workspace.getConfiguration('espruinovscode.tcp')
    .update('hosts', [...existing.map(a => a.path), addr.path], ConfigurationTarget.Global);
}

export async function removeTcpAddress(path: string) {
  const remaining = getSavedTcpAddresses().filter(a => a.path !== path).map(a => a.path);
  await workspace.getConfiguration('espruinovscode.tcp')
    .update('hosts', remaining, ConfigurationTarget.Global);
}

export function getConnectTimeout() {
  return tcpConfig().connectTimeout;
}

/** Espruino passes data around as "binary strings" (one char per byte) */
function binaryStringToBuffer(data: string | ArrayBuffer | Uint8Array): Buffer {
  if (typeof data === 'string') return Buffer.from(data, 'latin1');
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data));
  return Buffer.from(data);
}

export function registerTcpDevice() {
  let socket: net.Socket | undefined;

  const getPorts = (callback: (ports: EspruinoPort[] | undefined, instantPorts: boolean) => void) => {
    callback(getSavedTcpAddresses().map(a => ({
      path: a.path,
      description: `${a.host}:${a.port}`,
      type: 'socket' as const,
    })), true /* instantPorts */);
  };

  const open = (
    path: string,
    openCallback: (info?: EspruinoSerialConnectInfo) => void,
    receiveCallback: (data: ArrayBuffer) => void,
    disconnectCallback: (info?: EspruinoSerialConnectInfo) => void,
  ) => {
    const addr = parseTcpAddress(path);
    if (!addr) {
      // Goes through serial.js' "disconnected before connected" path, which hands the
      // error to the connect callback instead of leaving the device half-open
      disconnectCallback({ error: `Invalid TCP/IP address ${JSON.stringify(path)}` });
      return;
    }

    const { connectTimeout, keepAliveInterval } = tcpConfig();
    const s = new net.Socket();
    socket = s;
    let opened = false;
    let finished = false;
    let lastError: NodeJS.ErrnoException | undefined;

    const finish = (info?: EspruinoSerialConnectInfo) => {
      if (finished) return;
      finished = true;
      if (socket === s) socket = undefined;
      disconnectCallback(info);
    };

    s.setNoDelay(true);
    s.setTimeout(connectTimeout, () => {
      if (!opened) {
        lastError = Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
        s.destroy();
      }
    });

    s.on('connect', () => {
      opened = true;
      s.setTimeout(0);
      if (keepAliveInterval > 0) s.setKeepAlive(true, keepAliveInterval);
      // TCP has its own back-pressure and Espruino's telnet server only reads what it has
      // room for, so the 19-byte throttling meant for UARTs is not needed. Not forced,
      // so 'Throttle Send = Always' in the settings still wins.
      Espruino.Core.Serial.setSlowWrite(false);
      openCallback({ portName: addr.path });
    });

    s.on('data', (data: Buffer) => {
      // copy into a standalone ArrayBuffer (node Buffers can share a larger pool)
      receiveCallback(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
    });

    s.on('error', (err: NodeJS.ErrnoException) => {
      lastError = err;
      console.error('Espruino TCP/IP error', err);
      // 'close' always follows 'error'
    });

    s.on('close', () => {
      if (!opened) {
        finish({ error: describeSocketError(lastError, addr) });
      } else {
        finish(lastError ? { error: describeSocketError(lastError, addr) } : undefined);
      }
    });

    s.connect({ host: addr.host, port: addr.port });
  };

  const write = (data: string, callback?: () => void) => {
    const s = socket;
    if (!s || s.destroyed || !s.writable) {
      callback?.();
      return;
    }
    s.write(binaryStringToBuffer(data), () => callback?.());
  };

  const close = () => {
    const s = socket;
    if (!s) return;
    s.end();
    // Don't wait forever for the device to acknowledge the close (e.g. Wi-Fi already gone)
    setTimeout(() => { if (!s.destroyed) s.destroy(); }, 1000).unref?.();
  };

  const devices = Espruino.Core.Serial.devices;
  // Drop the stock node socket implementation so tcp:// paths are routed to us
  for (let i = devices.length - 1; i >= 0; i--) {
    if (devices[i].name === 'Node Socket' || devices[i].name === DEVICE_NAME) devices.splice(i, 1);
  }
  devices.push({
    name: DEVICE_NAME,
    getPorts,
    open,
    write,
    close,
    maxWriteLength: 512,
  });

  return {
    dispose() {
      close();
      const i = devices.findIndex(d => d.name === DEVICE_NAME);
      if (i >= 0) devices.splice(i, 1);
    }
  };
}
