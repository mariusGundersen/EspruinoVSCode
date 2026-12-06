# espruinoVSCode README

Work with Espruino devices directly in VSCode.

## Features

Currently it supports a limited feature set:

* Connect to usb/serial and bluetooth devices
* Interact using terminal
* See the board information (version, flash, etc)
* See and interact with files stored on the device
* Upload a file to the device

## Extension Settings

Most of the Espruino configs are exposed as settings.

## Bluetooth Setup (Linux)

On Linux, `espruino` uses `node-ble` to communicate with BlueZ over D-Bus without requiring native BLE addons. To grant your user permission to access BlueZ, create `/etc/dbus-1/system.d/node-ble.conf` (replacing `1000` with your user ID from `id -u`):

```xml
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-BUS Bus Configuration 1.0//EN"
  "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <policy user="1000">
    <allow own="org.bluez"/>
    <allow send_destination="org.bluez"/>
    <allow send_interface="org.bluez.GattCharacteristic1"/>
    <allow send_interface="org.bluez.GattDescriptor1"/>
    <allow send_interface="org.freedesktop.DBus.ObjectManager"/>
    <allow send_interface="org.freedesktop.DBus.Properties"/>
  </policy>
</busconfig>
```

## Local Development & Packaging

To install dependencies and build a `.vsix` package locally on Linux (using `node-ble` without building optional native modules such as `@abandonware/noble` or `wrtc`):

```bash
npm ci --omit=optional
npm install --omit=optional --no-save node-ble@1.13.0
npm run compile
npm run lint
npm run vsce:package
```

Install the generated `.vsix` in VS Code with:

```bash
code --install-extension espruinovscode-*.vsix
```

## Known Issues

This is very early stuff, many things might not work and more things have not been properly tested.
