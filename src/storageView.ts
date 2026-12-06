import { writeFile } from "fs/promises";
import path from "path";
import { CancellationToken, Event, EventEmitter, ExtensionContext, TextDocumentContentProvider, TreeDataProvider, TreeItem, TreeItemCollapsibleState, Uri, commands, window, workspace } from "vscode";
import { getIcon } from "./utils";

export default function initStorageView(context: ExtensionContext) {
  const storageTreeDataProvider = new StorageTreeDataProvider();
  const espruinoStorageDocumentContentProvider = new EspruinoStorageDocumentContentProvider();
  context.subscriptions.push(commands.registerCommand('espruinovscode.storage.refresh', storageTreeDataProvider.refresh));
  context.subscriptions.push(commands.registerCommand('espruinovscode.storage.delete', storageTreeDataProvider.delete));
  context.subscriptions.push(commands.registerCommand('espruinovscode.storage.deleteAll', storageTreeDataProvider.delete));
  context.subscriptions.push(commands.registerCommand('espruinovscode.storage.downloadFile', storageTreeDataProvider.downloadAndSaveFile));
  context.subscriptions.push(commands.registerCommand('espruinovscode.storage.uploadFile', storageTreeDataProvider.uploadFile));
  context.subscriptions.push(commands.registerCommand('espruinovscode.storage.showHiddenFiles', storageTreeDataProvider.toggleHiddenFiles));
  context.subscriptions.push(commands.registerCommand('espruinovscode.storage.hideHiddenFiles', storageTreeDataProvider.toggleHiddenFiles));
  context.subscriptions.push(workspace.registerTextDocumentContentProvider("espruino", espruinoStorageDocumentContentProvider));

  return async () => {
    const storageTree = window.createTreeView('espruinovscode-storage', {
      treeDataProvider: storageTreeDataProvider,
      dragAndDropController: {
        dropMimeTypes: ['text/uri-list'],
        dragMimeTypes: [],
        async handleDrop(target, dataTransfer, token) {
          console.log(dataTransfer);
          const files = (await dataTransfer.get('text/uri-list')?.asString())?.split('\r\n');
          if (!files) return;
          storageTreeDataProvider.upload(files.map(f => Uri.parse(f)));
        },
      }
    });

    await storageTreeDataProvider.refresh();
    return () => {
      storageTreeDataProvider.clear();
      storageTree.dispose();
    };
  };
}

interface StorageFile {
  readonly name: string;
  readonly uri: Uri;
  readonly type: 'StorageFile' | 'file';
  readonly size: number;
}

class StorageTreeDataProvider implements TreeDataProvider<StorageFile> {
  private _showHiddenFiles = false;
  private _files: StorageFile[] = [];
  private _onDidChangeTreeData: EventEmitter<any> = new EventEmitter<any>();
  readonly onDidChangeTreeData: Event<any> = this._onDidChangeTreeData.event;
  async getChildren(file?: StorageFile) {
    if (file) return [];

    if (this._showHiddenFiles) {
      return this._files;
    } else {
      return this._files.filter(f => !f.name.startsWith('.'));
    }
  }

  clear() {
    this._files = [];
    this._onDidChangeTreeData.fire(undefined);
  }

  getTreeItem(file: StorageFile) {
    const treeItem = new TreeItem(file.name, TreeItemCollapsibleState.None);

    const icon = file.type === 'StorageFile' ? 'files' : 'file';
    treeItem.iconPath = getIcon(icon);

    treeItem.tooltip = file.size + ' bytes';

    treeItem.command = { command: 'vscode.open', title: "Open", arguments: [file.uri] };

    return treeItem;
  }

  refresh = () => window.withProgress({ location: { viewId: 'espruinovscode-storage' } }, async () => {
    const entries = await executeExpression<[string, number, number][]>(
      `(function(){var s=require('Storage'),l=s.list().sort(),sf={},o=[];l.forEach(function(n){if(n.slice(-1)==="\\x01")sf[n.slice(0,-1)]=1;});l.forEach(function(n){var p=n.slice(0,-1);if(sf[p]){if(n.slice(-1)==="\\x01")o.push([p,1,s.open(p,'r').getLength()]);}else{var d=s.read(n);o.push([n,0,d?d.length:0]);}});return o;})()`
    );
    this._files = (entries ?? []).map(([name, isStorageFile, size]) => ({
      name,
      uri: Uri.parse(`espruino:${name}`),
      type: isStorageFile ? 'StorageFile' : 'file',
      size
    }));

    this._onDidChangeTreeData.fire(undefined);
  });

  delete = async (file: StorageFile | undefined) => {
    const confirmLabel = file ? 'Delete' : 'Erase All';
    const message = file
      ? `Delete "${file.name}" from Espruino Storage?`
      : 'Delete ALL files from Espruino Storage? On Bangle.js this will erase all installed apps and bootloader.';
    const confirmed = await window.showWarningMessage(message, { modal: true }, confirmLabel);
    if (confirmed !== confirmLabel) {
      return;
    }

    await window.withProgress({ location: { viewId: 'espruinovscode-storage' } }, async () => {
      if (file) {
        if (file.type === 'StorageFile') {
          await executeExpression(`require('Storage').open(${JSON.stringify(file.name)}, 'w').erase()`);
        } else {
          await executeExpression(`require('Storage').erase(${JSON.stringify(file.name)})`);
        }
      } else {
        await executeExpression(`require('Storage').eraseAll()`);
      }
      await this.refresh();
    });
  };

  upload = (files: Uri[]) => window.withProgress({ location: { viewId: 'espruinovscode-storage' } }, async () => {
    for (const uri of files) {
      const bytes = await workspace.fs.readFile(uri);
      console.log(uri, bytes);
      const data = Buffer.from(bytes).toString('latin1');
      await new Promise<void>(res => Espruino.Core.Utils.uploadFile(path.basename(uri.path), data, res));
    }
    await this.refresh();
  });

  uploadFile = async () => {
    const result = await window.showOpenDialog({ canSelectMany: true });
    if (!result) return;
    await this.upload(result);
  };

  downloadAndSaveFile = async (file: StorageFile) => {
    const uri = await window.showSaveDialog({ defaultUri: file.uri.with({ scheme: 'file' }) });
    if (!uri) return;

    const doc = await workspace.openTextDocument(file.uri);
    await writeFile(uri.fsPath, doc.getText());
  };

  toggleHiddenFiles = () => {
    this._showHiddenFiles = !this._showHiddenFiles;
    commands.executeCommand('setContext', 'espruinovscode.storage.showHiddenFiles', this._showHiddenFiles);
    this._onDidChangeTreeData.fire(undefined);
  };
}


class EspruinoStorageDocumentContentProvider implements TextDocumentContentProvider {
  onDidChange?: Event<Uri> | undefined;
  provideTextDocumentContent = async (uri: Uri, token: CancellationToken): Promise<string> => window.withProgress({ location: { viewId: 'espruinovscode-storage' } }, async () => {
    const content = await new Promise<string | undefined>(res => Espruino.Core.Utils.downloadFile(uri.path, res));
    if (!content) throw new Error("Could not open " + uri);
    return content;
  });
};

async function executeExpression<T>(expression: string) {
  const json = await new Promise<string>(res => Espruino.Core.Utils.executeExpression(expression, res));
  return JSON.parse(json) as T;
}
