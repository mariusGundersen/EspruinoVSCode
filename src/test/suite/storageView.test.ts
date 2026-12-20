import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { init } from '../../serial.js';

// Loads initStorageView() directly from compiled out/storageView.js so the test
// runs unchanged before and after `git checkout 34ffe1a -- src/storageView.ts src/extension.ts`.
function loadInitStorageView() {
  const code = fs.readFileSync(path.resolve(__dirname, '../../storageView.js'), 'utf8');
  const vscodeStub = {
    EventEmitter: class {
      event = () => ({ dispose() {} });
      fire() {}
    },
    TreeItem: class {},
    TreeItemCollapsibleState: { None: 0 },
    Uri: { parse: (s: string) => s },
    commands: {
      registerCommand: () => ({ dispose() {} }),
      executeCommand: () => {}
    },
    window: {
      createTreeView: () => ({ dispose() {} }),
      withProgress: (_opts: unknown, task: () => Promise<unknown>) => task()
    },
    workspace: {
      registerTextDocumentContentProvider: () => ({ dispose() {} })
    }
  };
  const customRequire = (id: string) => {
    if (id === 'vscode') return vscodeStub;
    if (id === './utils') return { getIcon: () => '' };
    return require(id);
  };
  const mod: { exports: any } = { exports: {} };
  new Function('require', 'exports', 'module', code)(customRequire, mod.exports, mod);
  return mod.exports.default as (context: any) => () => Promise<() => void>;
}

suite('Storage view connect()', () => {
  const originalEspruino = (globalThis as any).Espruino;

  teardown(() => {
    (globalThis as any).Espruino = originalEspruino;
  });

  test('connected processor finishes without waiting for slow Storage refresh', async () => {
    const processors: Record<string, (data: any, done: (data: any) => void) => void> = {};
    let finishStorageList: ((result: string) => void) | undefined;

    (globalThis as any).Espruino = {
      addProcessor(name: string, cb: (data: any, done: (data: any) => void) => void) {
        processors[name] = cb;
      },
      Core: {
        Utils: {
          getEspruinoPrompt(cb?: () => void) {
            cb?.();
          },
          executeExpression(_expr: string, cb: (result: string) => void) {
            // Simulate a slow Storage.list() / file scan on a device with many files
            finishStorageList = cb;
          }
        }
      }
    };

    const initStorageView = loadInitStorageView();
    const disposable = init(initStorageView({ subscriptions: [] }));

    let connectedDone = false;
    processors['connected']({}, () => {
      connectedDone = true;
    });

    await new Promise(r => setTimeout(r, 25));

    assert.strictEqual(
      connectedDone,
      true,
      "Expected 'connected' processor to finish without waiting for Storage refresh"
    );

    // Clean up pending Storage.list() promise
    finishStorageList?.('[]');
    disposable.dispose();
  });
});
