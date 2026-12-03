# EverDrive USB Manager

Local web app to browse and manage the SD card of a **Mega EverDrive PRO** or **FXPAK PRO** (Krikzz) over USB.

**This project is under active development.** Expect bugs, incomplete features, and breaking changes.

**Not affiliated with Krikzz.** This is an unofficial community tool. It is not an official Krikzz product or supported by Krikzz.

It does **not** flash firmware, update the MCU, or send host resets.

## Requirements

- Windows, Chrome or Edge (Web Serial)
- Mega EverDrive PRO **or** FXPAK PRO connected by USB
- For FXPAK: SNES powered on, data micro-USB, firmware **v1.11.0+**
- Python 3 (to serve the page locally)

## Run

```bat
gestor\ABRIR.bat
```

Or from the project root:

```bat
python -m http.server 8765 --bind 127.0.0.1
```

Open [http://127.0.0.1:8765/](http://127.0.0.1:8765/), click **Connect**, and choose the cart port:

- Mega EverDrive PRO — USB VID `38DF`
- FXPAK PRO — USB VID `1209` / PID `5A22`

The app detects which cart it is and switches branding, facts, and features.

## What it can do

### Both carts

- List, upload, download, create folders, and delete files on the SD
- Block deletes under the system folder (`MEGA/` on Mega ED, `sd2snes/` on FXPAK)
- Ask for the exact name before deleting anything else

### Mega EverDrive PRO only

- Read device info and voltages
- Install menu themes (`.bgr`) into `MEGA/themes`, preview with a matching PNG, apply to `MEGA/sys/theme.bgr`, or restore the factory theme

### FXPAK PRO only

- Show firmware / device / current ROM
- **Boot** a ROM from the file list, or **Upload + Boot** from the PC

## Layout

```
gestor/             web UI and protocol code
gestor/adapters/    Mega (edlink) and FXPAK (USBA) backends
images/             logos and textures used by the UI
index.html          redirects to /gestor/
```

## Protocol

- Mega ED PRO: USB framing follows [edlink](https://github.com/krikzz/edlink) (MIT). Command codes match [mega-ed-pub](https://github.com/krikzz/mega-ed-pub) (MIT). Whitelist of SD/status commands in `gestor/protocol.js`.
- FXPAK PRO: native USBA 512-byte packets (same as usb2snes / `send_fxpak.py`). Helpers in `gestor/protocol-fxpak.js`.

## Disclaimer

Use of this software is **at your own risk**. You are solely responsible for any damage to your EverDrive, SD card, console, computer, or data. The authors accept no liability for loss, corruption, or hardware failure resulting from its use.

## License

Code in this repository is available for personal use with your own EverDrive. Product names and logos belong to their owners (Krikzz, Sega, ikari_01).
