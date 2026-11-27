@echo off
cd /d "%~dp0.."
echo Mega EverDrive PRO manager at http://127.0.0.1:8765/
echo Close with Ctrl+C. Use Chrome or Edge and pick COM18.
start "" "http://127.0.0.1:8765/"
python -m http.server 8765 --bind 127.0.0.1
