/**
 * Helpers for TCP/IP addresses of Espruino devices (e.g. ESP32 telnet console on port 23).
 * Kept free of the vscode API so it can be unit-tested with plain node.
 */

export const DEFAULT_TCP_PORT = 23;
export const TCP_PREFIX = 'tcp://';

export interface TcpAddress {
  host: string;
  port: number;
  /** Canonical form, always `tcp://host:port` (IPv6 hosts in brackets) */
  path: string;
}

/**
 * Parse what a user typed into a canonical address.
 * Accepts `192.168.1.50`, `esp32.local`, `host:2323`, `tcp://host`, `tcp://host:23`,
 * `[fe80::1]`, `[fe80::1]:23`, `telnet://host`. Returns undefined if it can't be parsed.
 */
export function parseTcpAddress(input: string): TcpAddress | undefined {
  let s = input.trim();
  if (!s) return undefined;
  s = s.replace(/^(tcp|telnet):\/\//i, '');
  s = s.replace(/\/+$/, '');
  if (!s || /\s|\//.test(s)) return undefined;

  let host: string;
  let portStr: string | undefined;

  const v6 = /^\[([0-9a-fA-F:.%a-zA-Z0-9]+)\](?::(\d+))?$/.exec(s);
  if (v6) {
    host = v6[1];
    portStr = v6[2];
  } else if ((s.match(/:/g) ?? []).length > 1) {
    // bare IPv6 without brackets - no port possible
    host = s;
  } else {
    const i = s.lastIndexOf(':');
    if (i >= 0) {
      host = s.slice(0, i);
      portStr = s.slice(i + 1);
      if (portStr === '') return undefined;
    } else {
      host = s;
    }
  }

  if (!host) host = 'localhost';
  if (!/^[0-9a-zA-Z.\-_:%]+$/.test(host)) return undefined;

  let port = DEFAULT_TCP_PORT;
  if (portStr !== undefined) {
    if (!/^\d+$/.test(portStr)) return undefined;
    port = parseInt(portStr, 10);
    if (port < 1 || port > 65535) return undefined;
  }

  const hostPart = host.includes(':') ? `[${host}]` : host;
  return { host, port, path: `${TCP_PREFIX}${hostPart}:${port}` };
}

export function isTcpPath(path: string) {
  return path.toLowerCase().startsWith(TCP_PREFIX);
}

/** Turn a node socket error into something a human understands */
export function describeSocketError(err: NodeJS.ErrnoException | undefined, addr: TcpAddress): string {
  const where = `${addr.host}:${addr.port}`;
  switch (err?.code) {
    case 'ECONNREFUSED':
      return `${where} refused the connection - is the device online and the telnet console enabled (port ${addr.port})?`;
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return `${where} is unreachable - check that the device is on the same network`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Could not resolve host name "${addr.host}"`;
    case 'ETIMEDOUT':
      return `Connection to ${where} timed out`;
    case 'ECONNRESET':
      return `Connection to ${where} was reset by the device`;
    default:
      return err?.message ? `${where}: ${err.message}` : `Connection to ${where} failed`;
  }
}
