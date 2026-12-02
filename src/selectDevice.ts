import { InputBoxValidationSeverity, QuickInputButton, QuickPickItem, QuickPickItemKind, ThemeIcon, window } from 'vscode';
import { bleStatusText, getBleStatus } from './bleDevice';
import { KNOWN_USB_VENDORS } from './serialPorts';
import { DEFAULT_TCP_PORT, parseTcpAddress, TcpAddress } from './tcpAddress';
import { getSavedTcpAddresses, removeTcpAddress, saveTcpAddress } from './tcpDevice';
import { getIcon } from './utils';

interface PortQuickPick extends QuickPickItem {
  port?: EspruinoPort;
  /** A tcp address typed into the filter box that isn't saved yet */
  typed?: TcpAddress;
  /** Opens an input box for a tcp address */
  askTcp?: boolean;
  /** Explains why Bluetooth isn't available */
  bleHelp?: boolean;
}

/** Extra fields our transports add to ports */
type PortExtras = {
  usb?: [number, number];
  unimportant?: boolean;
  altPaths?: string[];
  rssi?: number;
  hasUart?: boolean;
  kind?: string;
};
const extras = (port: EspruinoPort) => port as EspruinoPort & PortExtras;

const removeButton: QuickInputButton = { iconPath: new ThemeIcon('trash'), tooltip: 'Forget this address' };

/** Does the filter text look like something the user wants to connect to over TCP? */
function looksLikeAddress(value: string) {
  const v = value.trim();
  return /^(tcp|telnet):\/\//i.test(v)
    || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(v)
    || /^\[[0-9a-f:.]+\](:\d+)?$/i.test(v)
    || /^[\w-]+(\.[\w-]+)*\.(local|lan|home|fritz\.box)(:\d+)?$/i.test(v)
    || /^[\w.-]+:\d+$/.test(v);
}

export interface SelectDeviceOptions {
  tcpOnly?: boolean;
  /** Only USB/serial ports, no Bluetooth or TCP/IP */
  serialOnly?: boolean;
  /** Only Bluetooth LE devices */
  bleOnly?: boolean;
}

export default async function selectDevice(options: SelectDeviceOptions = {}): Promise<EspruinoPort | undefined> {
  if (options.tcpOnly) {
    const addr = await askForTcpAddress();
    return addr && toPort(addr);
  }

  const quickPick = window.createQuickPick<PortQuickPick>();
  let cancelled = false;
  let discovered: EspruinoPort[] = [];

  const render = () => {
    const items = buildItems(discovered, options, quickPick.value);
    // keep the highlighted entry when the list refreshes (BLE signal strength changes every second)
    const activePath = quickPick.activeItems[0]?.port?.path;
    quickPick.items = items;
    const keep = activePath && items.find(i => i.port?.path === activePath);
    if (keep) quickPick.activeItems = [keep];
  };

  try {
    quickPick.title = options.serialOnly ? 'Select serial port'
      : options.bleOnly ? 'Select Bluetooth LE device'
        : 'Select device';
    quickPick.placeholder = options.serialOnly ? 'Pick the USB/serial port of your board (searching...)'
      : options.bleOnly ? 'Scanning for Bluetooth LE devices... (type to filter by name)'
        : 'Pick a device, or type an IP address / host name (e.g. 192.168.1.50 or esp32.local:23)';
    quickPick.matchOnDescription = true;
    quickPick.matchOnDetail = true;
    quickPick.busy = true;
    render();

    continouslyGetPorts(ports => {
      discovered = ports;
      if (!cancelled) render();
      return cancelled;
    }, options.serialOnly).then(() => {
      quickPick.busy = false;
      if (options.serialOnly && !quickPick.items.some(i => i.port)) {
        quickPick.placeholder = 'No serial ports found - is the board plugged in (and the USB driver installed)?';
      }
    });

    quickPick.onDidChangeValue(render);
    quickPick.onDidTriggerItemButton(async e => {
      if (e.button === removeButton && e.item.port) {
        await removeTcpAddress(e.item.port.path);
        render();
      }
    });

    quickPick.show();

    const selectedItem = await new Promise<PortQuickPick | undefined>((res) => {
      quickPick.onDidAccept(() => res(quickPick.selectedItems[0]));
      quickPick.onDidHide(() => res(undefined));
    });

    if (!selectedItem) return undefined;

    if (selectedItem.bleHelp) {
      cancelled = true;
      quickPick.dispose();
      showBleHelp();
      return undefined;
    }

    if (selectedItem.typed) {
      await saveTcpAddress(selectedItem.typed);
      return toPort(selectedItem.typed);
    }

    if (selectedItem.askTcp) {
      cancelled = true;
      quickPick.dispose();
      const addr = await askForTcpAddress();
      return addr && toPort(addr);
    }

    return selectedItem.port;
  } finally {
    cancelled = true;
    quickPick.dispose();
  }
}

function buildItems(ports: EspruinoPort[], options: SelectDeviceOptions, filter: string): PortQuickPick[] {
  const usb = ports.filter(p => isSerialPort(p) && !extras(p).unimportant);
  const otherSerial = ports.filter(p => isSerialPort(p) && extras(p).unimportant);
  const ble = ports.filter(p => p.type === 'bluetooth' && !extras(p).unimportant);
  const otherBle = ports.filter(p => p.type === 'bluetooth' && extras(p).unimportant);

  const items: PortQuickPick[] = [];
  const section = (label: string, entries: PortQuickPick[]) => {
    if (!entries.length) return;
    items.push({ label, kind: QuickPickItemKind.Separator }, ...entries);
  };

  const showSerial = !options.bleOnly;
  const showBle = !options.serialOnly;
  const showTcp = !options.serialOnly && !options.bleOnly;

  // An address typed into the filter box
  if (showTcp) {
    const typed = looksLikeAddress(filter) ? parseTcpAddress(filter) : undefined;
    if (typed && !getSavedTcpAddresses().some(a => a.path === typed.path)) {
      items.push({
        label: `Connect to ${typed.host}:${typed.port}`,
        description: typed.path,
        detail: 'The address will be saved for next time',
        iconPath: getIcon('tcp'),
        alwaysShow: true,
        typed,
      });
    }
  }

  if (showSerial) section('USB / Serial', usb.map(serialItem));

  if (showBle) {
    const bleItems = ble.map(bleItem);
    const statusText = bleStatusText();
    if (statusText) {
      bleItems.push({
        label: `$(warning) ${statusText}`,
        detail: getBleStatus().state === 'starting' ? undefined : 'Select for help',
        alwaysShow: true,
        bleHelp: getBleStatus().state !== 'starting',
      });
    } else if (!bleItems.length && options.bleOnly) {
      bleItems.push({ label: '$(loading~spin) Searching for Espruino devices...', alwaysShow: true, bleHelp: false });
    }
    section('Bluetooth LE', bleItems);
  }

  if (showTcp) {
    const tcpItems: PortQuickPick[] = getSavedTcpAddresses().map(addr => ({
      label: `${addr.host}:${addr.port}`,
      description: addr.path,
      iconPath: getIcon('tcp'),
      buttons: [removeButton],
      port: toPort(addr),
    }));
    tcpItems.push({
      label: 'TCP/IP...',
      description: `Enter an IP address or host name (default port ${DEFAULT_TCP_PORT})`,
      iconPath: getIcon('tcp'),
      alwaysShow: true,
      askTcp: true,
    });
    section('Network (TCP/IP)', tcpItems);
  }

  if (showBle) section('Other Bluetooth LE devices', otherBle.map(bleItem));
  if (showSerial) section('Other serial ports (Bluetooth audio, modems...)', otherSerial.map(serialItem));

  return items;
}

function hex4(n: number) {
  return (n ?? 0).toString(16).padStart(4, '0');
}

function serialItem(port: EspruinoPort): PortQuickPick {
  const x = extras(port);
  const name = port.description
    || (x.usb && KNOWN_USB_VENDORS[x.usb[0]])
    || port.path.replace(/^\/dev\/(tty|cu)\./, '').replace(/^\/dev\//, '');
  const detail = [
    x.usb ? `USB ${hex4(x.usb[0])}:${hex4(x.usb[1])}` : undefined,
    x.altPaths?.length ? `also ${x.altPaths.join(', ')}` : undefined,
  ].filter(Boolean).join('  ·  ');
  return {
    label: name,
    description: port.path,
    detail: detail || undefined,
    port,
    iconPath: getIcon('usb'),
  };
}

/** ▂▄▆█ style signal bars from RSSI */
export function signalBars(rssi: number) {
  const level = rssi >= -60 ? 4 : rssi >= -70 ? 3 : rssi >= -80 ? 2 : 1;
  return '▂▄▆█'.split('').map((c, i) => (i < level ? c : '·')).join('');
}

function bleItem(port: EspruinoPort): PortQuickPick {
  const x = extras(port);
  const rssi = x.rssi ?? -100;
  const description = [`${signalBars(rssi)}  ${rssi} dBm`, x.kind].filter(Boolean).join('  ·  ');
  const detail = [
    x.hasUart ? '$(terminal) Espruino console (Nordic UART)' : '$(question) no UART service advertised',
    port.path.length > 20 ? `${port.path.slice(0, 8)}…` : port.path,
  ].join('  ·  ');
  return {
    label: port.description || port.path,
    description,
    detail,
    port,
    iconPath: getIcon('bluetooth'),
  };
}

function showBleHelp() {
  const s = getBleStatus();
  if (s.state === 'unavailable' && /not installed/.test(s.reason)) {
    window.showWarningMessage(
      "Bluetooth LE needs the '@abandonware/noble' module. In the extension's source folder run `npm install @abandonware/noble`, then rebuild and reinstall the .vsix.",
      { modal: true });
  } else if (s.state === 'unauthorized') {
    window.showWarningMessage(
      'VS Code is not allowed to use Bluetooth. Enable it in System Settings → Privacy & Security → Bluetooth, then restart VS Code.',
      { modal: true });
  } else if (s.state === 'poweredOff') {
    window.showWarningMessage('Bluetooth is switched off. Turn it on and try again.');
  } else {
    window.showWarningMessage(bleStatusText(s) ?? 'Bluetooth LE is not available.');
  }
}

async function askForTcpAddress(): Promise<TcpAddress | undefined> {
  const last = getSavedTcpAddresses().at(-1);
  const value = await window.showInputBox({
    title: 'Connect to Espruino over TCP/IP',
    placeHolder: '192.168.1.50, esp32.local, host:2323, tcp://host:23',
    prompt: `IP address or host name of the device. Port ${DEFAULT_TCP_PORT} (telnet console) is used if none is given.`,
    value: last ? `${last.host.includes(':') ? `[${last.host}]` : last.host}${last.port === DEFAULT_TCP_PORT ? '' : `:${last.port}`}` : undefined,
    ignoreFocusOut: true,
    validateInput: v => {
      if (!v.trim()) return undefined;
      const addr = parseTcpAddress(v);
      return addr ? { message: `Connect to ${addr.path}`, severity: InputBoxValidationSeverity.Info } : 'Not a valid address - use host, host:port or tcp://host:port';
    },
  });
  if (!value) return undefined;
  const addr = parseTcpAddress(value);
  if (!addr) return undefined;
  await saveTcpAddress(addr);
  return addr;
}

function toPort(addr: TcpAddress): EspruinoPort {
  return { type: 'socket', description: `${addr.host}:${addr.port}`, path: addr.path };
}

function isSerialPort(port: EspruinoPort) {
  return port.type !== 'socket' && port.type !== 'bluetooth';
}

async function getPorts() {
  return new Promise<{ ports: EspruinoPort[], callAgain: boolean }>(res => Espruino.Core.Serial.getPorts((ports, callAgain) => {
    res({ ports: ports ?? [], callAgain });
  }));
}

async function delay(ms: number) {
  return new Promise(res => setTimeout(res, ms));
}

/** Keep asking for ports (Bluetooth devices come and go) until the picker is closed */
async function continouslyGetPorts(update: (ports: EspruinoPort[]) => boolean, serialOnly = false) {
  while (true) {
    const { ports, callAgain } = await getPorts();
    const cancel = update(ports);
    if (cancel) break;
    // Serial ports are listed instantly; only Bluetooth scanning needs repeated calls
    if (!callAgain || (serialOnly && ports.some(isSerialPort))) break;
    await delay(1_000);
  }
}
