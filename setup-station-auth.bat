@echo off
setlocal
cd /d "%~dp0"

set "AUTH_SCRIPT="
if exist "%~dp0provision-station-auth.mjs" set "AUTH_SCRIPT=%~dp0provision-station-auth.mjs"
if not defined AUTH_SCRIPT if exist "%~dp0scripts\provision-station-auth.mjs" set "AUTH_SCRIPT=%~dp0scripts\provision-station-auth.mjs"

if not defined AUTH_SCRIPT goto :try_python
where node >nul 2>nul
if errorlevel 1 goto :try_python
node "%AUTH_SCRIPT%" --dir "%CD%" --interactive
goto :done

:try_python
where py >nul 2>nul
if not errorlevel 1 goto :run_py
where python >nul 2>nul
if not errorlevel 1 goto :run_python
echo Node.js or Python 3 is required to set station password.
goto :done

:run_py
py -3 -c "import getpass,hashlib,json,pathlib,secrets; d=pathlib.Path.cwd(); print('=== NTN Station Password Setup ==='); print('Target dir:', d); p1=''; p2=''; exec('while True:\n p1=getpass.getpass(\"Enter station password (min 6 chars): \")\n if len(p1)<6: print(\"Password must be at least 6 chars.\"); continue\n p2=getpass.getpass(\"Confirm station password: \")\n if p1!=p2: print(\"Passwords do not match.\"); continue\n break'); salt=secrets.token_bytes(16); iters=100000; h=hashlib.pbkdf2_hmac('sha256',p1.encode('utf-8'),salt,iters,32); out=d/'station-auth.local.json'; out.write_text(json.dumps({'saltHex':salt.hex(),'iterations':iters,'hashHex':h.hex(),'idleTimeoutMs':1800000,'maxFailures':5,'lockoutMs':60000},indent=2)+'\n',encoding='utf-8'); print('Saved ->', out)"
goto :done

:run_python
python -c "import getpass,hashlib,json,pathlib,secrets; d=pathlib.Path.cwd(); print('=== NTN Station Password Setup ==='); print('Target dir:', d); p1=''; p2=''; exec('while True:\n p1=getpass.getpass(\"Enter station password (min 6 chars): \")\n if len(p1)<6: print(\"Password must be at least 6 chars.\"); continue\n p2=getpass.getpass(\"Confirm station password: \")\n if p1!=p2: print(\"Passwords do not match.\"); continue\n break'); salt=secrets.token_bytes(16); iters=100000; h=hashlib.pbkdf2_hmac('sha256',p1.encode('utf-8'),salt,iters,32); out=d/'station-auth.local.json'; out.write_text(json.dumps({'saltHex':salt.hex(),'iterations':iters,'hashHex':h.hex(),'idleTimeoutMs':1800000,'maxFailures':5,'lockoutMs':60000},indent=2)+'\n',encoding='utf-8'); print('Saved ->', out)"

:done
echo.
pause
