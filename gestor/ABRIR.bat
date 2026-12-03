@echo off
cd /d "%~dp0.."
echo EverDrive USB manager at http://127.0.0.1:8765/
echo Close with Ctrl+C. Chrome/Edge: pick Mega ED PRO or FXPAK PRO.
start "" "http://127.0.0.1:8765/"
python -m http.server 8765 --bind 127.0.0.1
