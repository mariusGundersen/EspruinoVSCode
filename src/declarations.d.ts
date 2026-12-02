declare global {
  type EspruinoPort = {
    description: string,
    path: string
  } & ({
    usb?: [number, number]
    unimportant?: boolean
    type?: undefined
  } | {
    rssi: number,
    type: 'bluetooth'
  } | {
    type: 'socket'
  })

  interface EspruinoSerialConnectInfo {
    error?: string;
    portName?: string
  }

  /** A transport implementation in Espruino.Core.Serial.devices (see EspruinoTools/core/serial.js) */
  interface EspruinoSerialDevice {
    name: string;
    getPorts(callback: (ports: EspruinoPort[] | undefined, instantPorts: boolean) => void, options?: unknown): void;
    open(
      path: string,
      openCallback: (info?: EspruinoSerialConnectInfo) => void,
      receiveCallback: (data: ArrayBuffer) => void,
      disconnectCallback: (info?: EspruinoSerialConnectInfo) => void
    ): void;
    write(data: string, callback?: () => void): void;
    close(): void;
    maxWriteLength?: number;
  }

  interface EspruinoBoardData {
    BOARD: string;
    VERSION: string;
    RAM: number;
  }

  var Espruino: {
    callProcessor(processor: string, data: any, callback: (data: any) => void): void;
    awaitProcessor(processor: string, data: any): Promise<any>;
    addProcessor(processor: string, callback: (data: any, done: (data: any) => void) => void): void;
    Config: {
      [key: string]: any
      set(key: string, value: any): void
    }
    Core: {
      CodeWriter: {
        writeToEspruino(code: string, callback?: () => void): void;
      },
      Config: {
        data: {
          [key: string]: { section: string }
        }
      },
      Env: {
        getBoardData(): EspruinoBoardData
      },
      Notifications: {
        success(message: string): void;
        error(message: string): void;
        warning(message: string): void;
        info(message: string): void;
      },
      Serial: {
        devices: EspruinoSerialDevice[];
        getPorts(callback: (ports: EspruinoPort[], shouldCallAgain: boolean) => void): void;
        setSlowWrite(slow: boolean, force?: boolean): void;
        open(path: string, opened: (info?: EspruinoSerialConnectInfo) => void, closed: (info?: unknown) => void): void;
        close(): void;
        write(data: string, showStatus?: boolean, callback?: () => void): void;
        startListening(callback: (data: ArrayBuffer) => void): void;
        isConnected(): boolean
      },
      Utils: {
        getEspruinoPrompt(callback?: () => void): void;
        executeExpression(code: string, callback: (result: string) => void): void;
        executeStatement(code: string, callback: (result: string) => void): void;
        parseJSONish<T>(json: string): T;
        downloadFile(fileName: string, callback: (result?: string) => void): void;
        uploadFile(fileName: string, contents: string, callback: () => void): void;

      }
    },
    Plugins: {
      LocalModules: {
        setCwd(cwd: string): void;
      }
    }
  }
}

export { }

