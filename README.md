# Mega EverDrive PRO Manager

Local web app to browse and manage the SD card of a **Mega EverDrive PRO** (Krikzz) over USB.

**This project is under active development.** Expect bugs, incomplete features, and breaking changes.

**Not affiliated with Krikzz.** This is an unofficial community tool. It is not an official Krikzz product or supported by Krikzz.

It does **not** flash firmware, update the MCU, or send host resets.

## Requirements

- Windows, Chrome or Edge (Web Serial)
- Mega EverDrive PRO connected by USB
- Python 3 (to serve the page locally)

## Run

```bat
gestor\ABRIR.bat
```

Or from the project root:

```bat
python -m http.server 8765 --bind 127.0.0.1
```

Open [http://127.0.0.1:8765/](http://127.0.0.1:8765/), click **Connect**, and choose the EverDrive port (USB VID `38DF`).

## What it can do

- Read device info and voltages
- List, upload, download, create folders, and delete files on the SD
- Install menu themes (`.bgr`) into `MEGA/themes`, preview with a matching PNG, apply to `MEGA/sys/theme.bgr`, or restore the factory theme
- Block deletes under the system `MEGA/` folder
- Ask for the exact name before deleting anything else

## Layout

```
gestor/     web UI and protocol code
images/     logos and textures used by the UI
index.html  redirects to /gestor/
```

## Protocol

USB framing follows [edlink](https://github.com/krikzz/edlink) (MIT). Command codes match Krikzz's official dev sources, [mega-ed-pub](https://github.com/krikzz/mega-ed-pub) (MIT, see `edio/everdrive.c`). Only a whitelist of SD/status commands is enabled in `gestor/protocol.js`.

## Disclaimer

Use of this software is **at your own risk**. You are solely responsible for any damage to your EverDrive, SD card, console, computer, or data. The authors accept no liability for loss, corruption, or hardware failure resulting from its use.

## License

Code in this repository is available for personal use with your own EverDrive. Product names and logos belong to their owners (Krikzz, Sega).
