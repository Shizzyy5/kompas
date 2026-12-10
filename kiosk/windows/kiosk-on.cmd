@echo off
rem Kompas: on kiosk mode (asks for administrator rights)
powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile -ExecutionPolicy Bypass -NoExit -File \"%~dp0kiosk-on.ps1\"'"
