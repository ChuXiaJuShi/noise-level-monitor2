#!/bin/bash

cd "$(dirname "$0")" || {
  echo "[エラー] プロジェクトフォルダを開けませんでした。"
  read -r -p "Enterキーを押して終了してください。"
  exit 1
}

clear
echo ""
echo "============================================================"
echo "  リアルタイム騒音レベル可視化システム"
echo "============================================================"
echo ""

if ! command -v python3 >/dev/null 2>&1; then
  echo "[エラー] Python 3が見つかりませんでした。"
  echo "Python 3をインストールしてから、もう一度お試しください。"
  echo "詳細は README_FIRST.txt を確認してください。"
  echo ""
  read -r -p "Enterキーを押して終了してください。"
  exit 1
fi

PORT=""
for CANDIDATE in $(seq 8000 8010); do
  if python3 -c "import socket,sys; s=socket.socket(); s.bind(('127.0.0.1', int(sys.argv[1]))); s.close()" "$CANDIDATE" >/dev/null 2>&1; then
    PORT="$CANDIDATE"
    break
  fi
done

if [ -z "$PORT" ]; then
  echo "[エラー] 利用できるポートが見つかりませんでした。"
  echo "8000～8010番ポートを使用中のアプリを終了してから再試行してください。"
  echo ""
  read -r -p "Enterキーを押して終了してください。"
  exit 1
fi

URL="http://127.0.0.1:${PORT}/"

echo "Python 3を確認しました。"
echo "使用ポート: ${PORT}"
echo ""
echo "ローカルWebサーバーを起動します。"
echo "URL: ${URL}"
echo ""
echo "------------------------------------------------------------"
echo "終了するときは、Webページで「測定停止」を押した後、"
echo "この画面で Control+C を押すか、このウィンドウを閉じてください。"
echo "------------------------------------------------------------"
echo ""

( sleep 0.9; open "$URL" ) >/dev/null 2>&1 &
python3 -m http.server "$PORT" --bind 127.0.0.1
SERVER_EXIT=$?

echo ""
if [ "$SERVER_EXIT" -ne 0 ]; then
  echo "[エラー] ローカルWebサーバーが予期せず終了しました。"
else
  echo "ローカルWebサーバーを終了しました。"
fi
echo ""
read -r -p "Enterキーを押して終了してください。"
exit "$SERVER_EXIT"
