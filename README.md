# espruinoVSCode README

Work with Espruino devices directly in VSCode.

## Features

Currently it supports a limited feature set:

* Connect to usb/serial, bluetooth and TCP/IP (telnet) devices
* Interact using terminal
* See the board information (version, flash, etc)
* See and interact with files stored on the device
* Upload a file to the device

## Connecting

* **Espruino: Connect to device** - all devices: USB/serial, Bluetooth and TCP/IP
* **Espruino: Connect to device over USB/Serial** - only serial ports; boards with common USB-serial chips (CH340, CP210x, FTDI, Espressif USB) are listed first
* **Espruino: Connect to device over Bluetooth LE** - live scan with signal strength; Espruino devices (Nordic UART service or known board names) first
* **Espruino: Connect to device over TCP/IP (telnet)** - see below

Bluetooth LE needs the optional `@abandonware/noble` module (installed by `npm install`). On macOS, allow VS Code to use
Bluetooth in System Settings → Privacy & Security → Bluetooth when asked.

## TCP/IP (ESP32 / ESP8266 telnet console)

Boards with Wi-Fi run a telnet console on port 23. To connect:

* Run **Espruino: Connect to device** and type the IP address or host name straight into the picker
  (e.g. `192.168.1.50`, `esp32.local`, `192.168.1.50:2323`), or pick **TCP/IP...**
* or run **Espruino: Connect to device over TCP/IP (telnet)**

Addresses you connect to are saved in `espruinovscode.tcp.hosts` and listed in the picker next time
(use the trash icon to forget one). You can also add them in `settings.json`:

```json
"espruinovscode.tcp.hosts": ["192.168.1.50", "tcp://esp32-p4.local:23"],
"espruinovscode.tcp.connectTimeout": 5000,
"espruinovscode.tcp.keepAliveInterval": 5000
```

Notes:

* Espruino accepts only one telnet client; connecting from VS Code disconnects any other telnet session.
* A device that reboots or drops off Wi-Fi is detected (keep-alive) and you get a **Reconnect** button.
* Uploads over TCP are not throttled (TCP handles flow control), unless *Throttle Send* is set to *Always*.

## Extension Settings

Most of the Espruino configs are exposed as settings.

## Known Issues

This is very early stuff, many things might not work and more things have not been properly tested.
