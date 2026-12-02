/**
 * Make port discovery robust against broken or unsuitable EspruinoTools transports.
 *
 * In espruino 0.1.58 the Linux-only "Node-ble Bluetooth LE" transport (BlueZ over D-Bus) is
 * registered on every OS - its platform check is missing a `return`. On macOS/Windows its
 * getPorts() fails to connect to /var/run/dbus/system_bus_socket and never calls back, and
 * because Serial.getPorts() waits for *every* transport, no ports at all (not even USB serial)
 * ever reach the device picker.
 */

/** Transports that only work in a web browser, never in the VS Code extension host */
const BROWSER_ONLY = ['Web Audio', 'Web Bluetooth', 'Web Serial'];
const LINUX_ONLY = ['Node-ble Bluetooth LE'];

/** How long a transport may take to list its ports before it is skipped for this round */
const GET_PORTS_TIMEOUT = 4_000;

export function guardTransports(log: (msg: string) => void = console.log) {
  const devices = Espruino.Core.Serial.devices;

  const remove = (names: string[], why: string) => {
    for (let i = devices.length - 1; i >= 0; i--) {
      if (names.includes(devices[i].name)) {
        log(`Espruino: disabling transport "${devices[i].name}" (${why})`);
        devices.splice(i, 1);
      }
    }
  };

  if (process.platform !== 'linux') {
    remove(LINUX_ONLY, `Linux only, running on ${process.platform}`);
    (Espruino.Config as any).BLUETOOTH_LOW_ENERGY_DBUS = false;
  }
  remove(BROWSER_ONLY, 'browser only');

  for (const device of devices) {
    wrapGetPorts(device, log);
  }
}

/** Wrap a transport's getPorts so it always answers exactly once, even if it throws or hangs */
export function wrapGetPorts(device: EspruinoSerialDevice, log: (msg: string) => void = console.log) {
  const original = device.getPorts as EspruinoSerialDevice['getPorts'] & { __guarded?: boolean };
  if (original.__guarded) return;

  const guarded = function (this: unknown, callback: (ports: EspruinoPort[] | undefined, instantPorts: boolean) => void, options?: unknown) {
    let answered = false;
    const answer = (ports: EspruinoPort[] | undefined, instantPorts: boolean) => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      callback(ports, instantPorts);
    };
    const timer = setTimeout(() => {
      log(`Espruino: transport "${device.name}" did not list its ports within ${GET_PORTS_TIMEOUT / 1000}s - skipping it`);
      answer([], false /* ask again later */);
    }, GET_PORTS_TIMEOUT);
    try {
      original.call(this, answer, options);
    } catch (e) {
      log(`Espruino: transport "${device.name}" failed to list ports: ${e}`);
      answer([], true);
    }
  } as EspruinoSerialDevice['getPorts'] & { __guarded?: boolean };
  guarded.__guarded = true;
  device.getPorts = guarded;
}
