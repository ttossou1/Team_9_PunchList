@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Setting up PunchList Studio...
  py -3 -m venv .venv
  ".venv\Scripts\python.exe" -m pip install -r requirements.txt
)
start "PunchList Studio" http://127.0.0.1:8000
".venv\Scripts\python.exe" app.py --demo
pause
