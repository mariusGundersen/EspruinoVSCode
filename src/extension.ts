// The module 'vscode' contains the VS Code extensibility API
// Import the module and reference it with the alias vscode in your code below
import { dirname } from 'path';
import * as vscode from 'vscode';


//@ts-ignore
import * as espruino from "espruino";
import initBoardView from './boardView.js';
import { initConfig } from './config.js';
import selectDevice from './selectDevice.js';
import { init } from './serial.js';
import initStatusbar from './statusBar.js';
import initStorageView from './storageView.js';
import { initTerminal } from './terminal.js';


export interface SendCodeOptions {
  cwd?: string;
  saveToRam?: boolean;
  resetBeforeSend?: boolean;
}

export interface EspruinoExtensionApi {
  readonly onDidConnect: vscode.Event<EspruinoBoardData>;
  readonly onDidDisconnect: vscode.Event<void>;
  isConnected(): boolean;
  connect(): Promise<boolean>;
  disconnect(): Promise<void>;
  getBoardData(): EspruinoBoardData | undefined;
  sendCode(code: string, options?: SendCodeOptions): Promise<void>;
  evalExpression(expression: string): Promise<string>;
  executeStatement(statement: string): Promise<string>;
  getEspruino(): typeof Espruino;
}

// This method is called when your extension is activated
// Your extension is activated the very first time the command is executed
export async function activate(context: vscode.ExtensionContext): Promise<EspruinoExtensionApi> {

  // Use the console to output diagnostic information (console.log) and errors (console.error)
  // This line of code will only be executed once when your extension is activated
  console.log('Congratulations, your extension "espruinovscode" is now active!');
  console.log('espruino', espruino);

  const onDidConnectEmitter = new vscode.EventEmitter<EspruinoBoardData>();
  const onDidDisconnectEmitter = new vscode.EventEmitter<void>();
  context.subscriptions.push(onDidConnectEmitter, onDidDisconnectEmitter);

  let serialBusy = false;
  const runSerialOp = async <T>(op: () => Promise<T>): Promise<T> => {
    if (!Espruino.Core.Serial.isConnected()) throw new Error('Not connected to an Espruino device');
    if (serialBusy) throw new Error('Espruino device is busy with another operation');
    serialBusy = true;
    try {
      return await op();
    } finally {
      serialBusy = false;
    }
  };

  await new Promise<void>(resolve => espruino.init(() => {
    console.log('espruino init callback', Espruino);

    Espruino.awaitProcessor = (processor: string, data: any) => new Promise(res => Espruino.callProcessor(processor, data, res));

    Espruino.Core.Notifications.success = (message: string) => vscode.window.showInformationMessage(message);
    Espruino.Core.Notifications.error = (message: string) => vscode.window.showErrorMessage(message);
    Espruino.Core.Notifications.warning = (message: string) => vscode.window.showWarningMessage(message);
    Espruino.Core.Notifications.info = (message: string) => vscode.window.showInformationMessage(message);


    context.subscriptions.push(initConfig());

    context.subscriptions.push(init(
      initBoardView(),
      initStorageView(context),
      initTerminal(),
      initContext(),
      initStatusbar(context),
      () => {
        onDidConnectEmitter.fire(Espruino.Core.Env.getBoardData());
        return () => {
          serialBusy = false;
          onDidDisconnectEmitter.fire();
        };
      }
    ));

    context.subscriptions.push(vscode.commands.registerCommand('espruinovscode.serial.connect', async () => {

      if (Espruino.Core.Serial.isConnected()) {
        const action = await vscode.window.showWarningMessage("You are already connected to an Espruino device, do you want to disconnect from it?", "Disocnnect");
        if (action) await vscode.commands.executeCommand("espruinovscode.serial.disconnect");
        return;
      }

      const selectedDevice = await selectDevice();

      if (!selectedDevice) return;

      Espruino.Core.Serial.setSlowWrite(true);
      try {
        await vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification,
          title: `Connecting to ${selectedDevice.description}`
        }, () => connect(selectedDevice, () => vscode.window.showWarningMessage(`Disconnected from ${selectedDevice.description}`)));
      } catch (error: any) {
        vscode.window.showErrorMessage(`Connection failed ${error}`);
      }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('espruinovscode.serial.disconnect', async () => {
      console.log('disconnect command called');
      Espruino.Core.Serial.close();
    }));

    context.subscriptions.push(vscode.commands.registerCommand('espruinovscode.serial.sendCode', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const code = editor.document.getText(editor.selection);
      console.log('args', code);
      Espruino.Core.Utils.executeExpression(code, function (result) {
        editor.edit(editBuilder => {
          editBuilder.insert(editor.selection.end, `${editor.document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n'}//${result}`);
        });
        console.log('result:', result);
      });
    }));

    context.subscriptions.push(vscode.commands.registerCommand('espruinovscode.serial.sendFile', async (selectedFile?: vscode.Uri) => {
      selectedFile ??= vscode.window.activeTextEditor?.document.uri;

      if (!selectedFile) return;

      if (!Espruino.Core.Serial.isConnected()) return;

      Espruino.Config.set("MODULES_CWD", dirname(selectedFile.fsPath));

      const file = await vscode.workspace.openTextDocument(selectedFile);

      await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: `Sending ${selectedFile.fsPath} to Espruino device...`,
        cancellable: false
      }, () => runSerialOp(() => uploadCode(file.getText())));
    }));

    resolve();
  }));

  return {
    onDidConnect: onDidConnectEmitter.event,
    onDidDisconnect: onDidDisconnectEmitter.event,
    isConnected: () => Espruino.Core.Serial.isConnected(),
    connect: async () => {
      if (!Espruino.Core.Serial.isConnected()) {
        await vscode.commands.executeCommand('espruinovscode.serial.connect');
      }
      return Espruino.Core.Serial.isConnected();
    },
    disconnect: async () => {
      if (Espruino.Core.Serial.isConnected()) {
        await vscode.commands.executeCommand('espruinovscode.serial.disconnect');
      }
    },
    getBoardData: () => Espruino.Core.Serial.isConnected() ? Espruino.Core.Env.getBoardData() : undefined,
    sendCode: (code: string, options?: SendCodeOptions) => runSerialOp(async () => {
      const prevCwd = Espruino.Config.MODULES_CWD;
      const prevSave = Espruino.Config.SAVE_ON_SEND;
      const prevReset = Espruino.Config.RESET_BEFORE_SEND;
      Espruino.Config.MODULES_CWD = options?.cwd ?? "";
      if (options?.saveToRam) Espruino.Config.SAVE_ON_SEND = 0;
      if (options?.resetBeforeSend !== undefined) Espruino.Config.RESET_BEFORE_SEND = options.resetBeforeSend;
      try {
        await uploadCode(code);
      } finally {
        Espruino.Config.MODULES_CWD = prevCwd;
        Espruino.Config.SAVE_ON_SEND = prevSave;
        Espruino.Config.RESET_BEFORE_SEND = prevReset;
      }
    }),
    evalExpression: (expression: string) => runSerialOp(() => new Promise<string>((resolve, reject) => {
      Espruino.Core.Utils.executeExpression(expression, (res) => {
        if (res === undefined) reject(new Error('No response from Espruino device'));
        else resolve(res);
      });
    })),
    executeStatement: (statement: string) => runSerialOp(() => new Promise<string>((resolve, reject) => {
      Espruino.Core.Utils.executeStatement(statement, (res) => {
        if (res === undefined) reject(new Error('No response from Espruino device'));
        else resolve(res);
      });
    })),
    getEspruino: () => Espruino
  };
}

async function uploadCode(source: string) {
  await Espruino.awaitProcessor("sending", null);
  const code = await Espruino.awaitProcessor("transformForEspruino", source);
  if (code === undefined) throw new Error('Code transformation failed');
  await new Promise<void>(res => Espruino.Core.CodeWriter.writeToEspruino(code, res));
}

// This method is called when your extension is deactivated
export function deactivate() { }

function connect({ path }: EspruinoPort, onDisconnect: () => void) {
  const timeout = AbortSignal.timeout(10_000);
  const connecting = new Promise<string | undefined>((resolve, reject) => Espruino.Core.Serial.open(
    path,
    (info) => {
      if (timeout.aborted) reject('Timeout (10 seconds)');
      else if (info?.error) reject(info.error);
      else resolve(info?.portName);
    },
    onDisconnect));
  return Promise.race([connecting, new Promise((_, rej) => timeout.addEventListener('abort', () => rej('Timeout (10 seconds)')))]);
}

function initContext() {
  return async () => {
    await vscode.commands.executeCommand("setContext", "espruinovscode.serial.connected", true);

    return () => vscode.commands.executeCommand("setContext", "espruinovscode.serial.connected", false);
  };
}