@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 22.12 이상이 필요합니다. https://nodejs.org 에서 설치해 주세요. & pause & exit /b 1)
echo 준비하는 중입니다...
call npm install --silent --no-audit --no-fund || (echo 설치에 실패했습니다. & pause & exit /b 1)
call npm run -s dev:demo
pause
