@echo off
cd /d "%~dp0"
python -m oracle refresh
python -m oracle run
pause
