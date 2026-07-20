@echo off
setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"
title リアルタイム騒音レベル可視化システム

echo.
echo ============================================================
echo   リアルタイム騒音レベル可視化システム
echo ============================================================
echo.

set "PYTHON_CMD="
python -c "import sys; raise SystemExit(0 if sys.version_info.major == 3 else 1)" >nul 2>&1
if not errorlevel 1 set "PYTHON_CMD=python"

if not defined PYTHON_CMD (
  py -3 -c "import sys; raise SystemExit(0 if sys.version_info.major == 3 else 1)" >nul 2>&1
  if not errorlevel 1 set "PYTHON_CMD=py -3"
)

if not defined PYTHON_CMD (
  echo [エラー] Python 3が見つかりませんでした。
  echo.
  echo Python 3をインストールし、インストール画面で
  echo 「Add Python to PATH」にチェックを入れてください。
  echo 詳細は README_FIRST.txt を確認してください。
  echo.
  pause
  exit /b 1
)

%PYTHON_CMD% -c "import http.server" >nul 2>&1
if errorlevel 1 (
  echo [エラー] PythonのHTTPサーバー機能を読み込めませんでした。
  echo Python 3を再インストールしてから、もう一度お試しください。
  echo.
  pause
  exit /b 1
)

set "PORT="
for /L %%P in (8000,1,8010) do (
  if not defined PORT (
    %PYTHON_CMD% -c "import socket,sys; s=socket.socket(); s.bind(('127.0.0.1', int(sys.argv[1]))); s.close()" %%P >nul 2>&1
    if !errorlevel! equ 0 set "PORT=%%P"
  )
)

if not defined PORT (
  echo [エラー] 利用できるポートが見つかりませんでした。
  echo 8000～8010番ポートを使用中のアプリを終了してから、
  echo もう一度このファイルをダブルクリックしてください。
  echo.
  pause
  exit /b 1
)

set "URL=http://127.0.0.1:%PORT%/"

echo Python 3を確認しました。
echo 使用ポート: %PORT%
echo.
echo ローカルWebサーバーを起動します。
echo ブラウザが自動的に開くまで少しお待ちください。
echo.
echo URL: %URL%
echo.
echo ------------------------------------------------------------
echo 終了するときは、Webページで「測定停止」を押した後、
echo この画面で Ctrl+C を押すか、このウィンドウを閉じてください。
echo ------------------------------------------------------------
echo.

where powershell.exe >nul 2>&1
if errorlevel 1 (
  start "" "%URL%"
) else (
  start "" /b powershell.exe -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Milliseconds 900; Start-Process '%URL%'" >nul 2>&1
)

%PYTHON_CMD% -m http.server %PORT% --bind 127.0.0.1
set "SERVER_EXIT=%ERRORLEVEL%"

echo.
if not "%SERVER_EXIT%"=="0" (
  echo [エラー] ローカルWebサーバーが予期せず終了しました。
  echo 別のアプリがポートを使用していないか確認してください。
) else (
  echo ローカルWebサーバーを終了しました。
)
echo.
pause
exit /b %SERVER_EXIT%
