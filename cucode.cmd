@echo off
setlocal

set "SCRIPT_DIR=%~dp0"
set "MAIN=%SCRIPT_DIR%src\main.ts"

if not exist "%MAIN%" (
  echo cucode: missing "%MAIN%" >&2
  exit /b 1
)

if not defined BUN_EXE (
  where bun >nul 2>nul && set "BUN_EXE=bun"
)
if not defined BUN_EXE (
  if exist "%USERPROFILE%\.bun\bin\bun.exe" set "BUN_EXE=%USERPROFILE%\.bun\bin\bun.exe"
)
if not defined BUN_EXE (
  echo cucode: bun was not found on PATH. >&2
  echo Install Bun or set BUN_EXE to bun.exe. >&2
  exit /b 1
)

"%BUN_EXE%" "%MAIN%" %*
