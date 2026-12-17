import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

type ConnectFn = (port: EspruinoPort, onDisconnect: () => void) => Promise<string | undefined>;

// Loads connect() directly from compiled out/extension.js so the exact same test
// runs unchanged before and after `git checkout 904c682 -- src/extension.ts`.
function loadConnect(): ConnectFn {
  const code = fs.readFileSync(path.resolve(__dirname, '../../extension.js'), 'utf8');
  const stubRequire = () => ({});
  return new Function('require', 'exports', 'module', `${code}\nreturn connect;`)(stubRequire, {}, { exports: {} });
}

const connectUnderTest = loadConnect();

const testPort: EspruinoPort = {
  type: 'bluetooth',
  path: 'CE:B4:F7:C7:3A:F6',
  description: 'Bangle.js 3af6',
  rssi: -50
};

suite('Serial connect()', () => {
  const originalEspruino = (globalThis as any).Espruino;
  const originalAbortTimeout = AbortSignal.timeout;

  teardown(() => {
    (globalThis as any).Espruino = originalEspruino;
    AbortSignal.timeout = originalAbortTimeout;
  });

  test('closes serial connection on timeout so isConnected() does not stay stuck true', async () => {
    // Shorten the 10s AbortSignal.timeout to 25ms for both old and new connect()
    AbortSignal.timeout = () => originalAbortTimeout(25);

    let connected = false;
    let closeCalls = 0;
    let lateOpenCallback: ((info?: EspruinoSerialConnectInfo) => void) | undefined;

    (globalThis as any).Espruino = {
      Core: {
        Serial: {
          open(_path: string, opened: (info?: EspruinoSerialConnectInfo) => void) {
            // Mirrors espruino/core/serial.js: currentDevice is set immediately when open starts
            connected = true;
            lateOpenCallback = opened;
          },
          close() {
            closeCalls++;
            connected = false;
          },
          isConnected() {
            return connected;
          }
        }
      }
    };

    await assert.rejects(
      () => connectUnderTest(testPort, () => {}),
      /Timeout \(10 seconds\)/
    );

    assert.strictEqual(closeCalls, 1, 'Expected Serial.close() to be called when connect() times out');
    assert.strictEqual(connected, false, 'Expected Serial.isConnected() to be false after timeout');

    // Even if the underlying open finishes late after timeout, it stays disconnected
    lateOpenCallback?.({ portName: testPort.path });
    assert.strictEqual(connected, false, 'Expected Serial.isConnected() to remain false if open() finishes after timeout');
  });
});
