@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title NTN 工厂工位口令设置

set "AUTH_SCRIPT="
if exist "%~dp0provision-station-auth.mjs" (
  set "AUTH_SCRIPT=%~dp0provision-station-auth.mjs"
) else if exist "%~dp0scripts\provision-station-auth.mjs" (
  set "AUTH_SCRIPT=%~dp0scripts\provision-station-auth.mjs"
)

where node >nul 2>nul
if not errorlevel 1 if defined AUTH_SCRIPT (
  node "%AUTH_SCRIPT%" --dir "%CD%" --interactive
  goto :done
)

set "PY_CMD="
where py >nul 2>nul
if not errorlevel 1 (
  set "PY_CMD=py -3"
) else (
  where python >nul 2>nul
  if not errorlevel 1 set "PY_CMD=python"
)

if defined PY_CMD (
  %PY_CMD% -c "import getpass, hashlib, json, pathlib, secrets; d=pathlib.Path(r'%CD%'); print('=== NTN 工厂测试工位口令设置 ==='); print('目标工位目录:', d); print(); exec('''while True:\n p1=getpass.getpass('请输入工位授权口令（至少 6 位字符，输入时不回显）: ')\n if len(p1)<6: print('口令长度不足 6 位，请重新输入。'); continue\n p2=getpass.getpass('请再次输入工位授权口令确认: ')\n if p1!=p2: print('两次输入的口令不一致，请重新输入。'); continue\n break\nsalt=secrets.token_bytes(16); iters=100000; h=hashlib.pbkdf2_hmac('sha256', p1.encode('utf-8'), salt, iters, 32)\nout=d/'station-auth.local.json'\nout.write_text(json.dumps({'saltHex':salt.hex(),'iterations':iters,'hashHex':h.hex(),'idleTimeoutMs':1800000,'maxFailures':5,'lockoutMs':60000}, indent=2)+'\\n', encoding='utf-8')\nprint('\\n工位口令配置已写入 ->', out)\nprint('现在可打开或刷新网页，点击「🔒 工厂测试」并输入刚才设置的口令解锁。')''')"
  goto :done
)

echo 未检测到 Node.js 或 Python 3，无法设置工位口令。请先安装 Node.js 或 Python 3 后重试。
exit /b 1

:done
echo.
pause
