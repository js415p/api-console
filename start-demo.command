#!/bin/bash
# macOS: Finder에서 더블클릭하면 체험 모드를 켠다
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null; then
  echo "Node.js 22.12 이상이 필요합니다. https://nodejs.org 에서 설치해 주세요."
  exit 1
fi
echo "준비하는 중입니다..."
npm install --silent --no-audit --no-fund || { echo "설치에 실패했습니다."; exit 1; }
npm run -s dev:demo
