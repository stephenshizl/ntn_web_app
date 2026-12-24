// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0
import { registerExtraGuideSections } from "./user-guide.js";

export const FACTORY_BUILD = true;

const FACTORY_PASSWORD_GUIDE = {
  zh: [{
    heading: "10. 工程/工厂测试模式口令设置（Windows / Ubuntu / macOS）",
    paragraphs: [
      "工厂测试模块在未初始化本机口令文件（station-auth.local.json）前处于锁定保护状态，服务端会返回 403/503。口令至少 6 位字符，必须生成在部署根目录（与 start.bat / start.sh / start_server.py 同级），仅保存于本机，切勿提交到 Git 仓库。",
      "Ubuntu / Linux（x86_64 与 Ubuntu Touch，无需 Node.js）：进入实际部署目录（例如 ~/ntn-console/ 或本机服务目录 ~/.local/share/mkb-ntn/factory）后执行 python3 provision_station_auth.py，按提示输入两次口令即可生成配置；随后重启服务（重新运行 ./start.sh 或 systemctl --user restart mkb-ntn-web.service）。",
      "Windows：进入部署目录（如 D:\\ntn-console\\），双击 setup-station-auth.bat（或终端运行 python3 provision_station_auth.py / node provision-station-auth.mjs），按提示输入两次口令生成配置后重新启动 start.bat。",
      "macOS（无需 Node.js）：进入部署目录（如 ~/ntn-console/），执行 python3 provision_station_auth.py（或 node provision-station-auth.mjs），输入两次口令后重启 ./start.sh。"
    ]
  }],
  en: [{
    heading: "10. Factory / Engineering Station Password Setup (Windows / Ubuntu / macOS)",
    paragraphs: [
      "The factory test module stays locked (HTTP 403/503) until station-auth.local.json is created in the same root folder as start.bat / start.sh / start_server.py. Use at least 6 characters; never commit this file to Git.",
      "Ubuntu / Linux (x86_64 & Ubuntu Touch, NO Node.js required): cd into the deploy folder (e.g. ~/ntn-console/ or ~/.local/share/mkb-ntn/factory) and run python3 provision_station_auth.py, enter the password twice, then restart ./start.sh or systemctl --user restart mkb-ntn-web.service.",
      "Windows: Inside the deploy folder (e.g. D:\\ntn-console\\), run setup-station-auth.bat (or python3 provision_station_auth.py / node provision-station-auth.mjs), enter the password twice, then restart start.bat.",
      "macOS (NO Node.js required): cd into the deploy folder (e.g. ~/ntn-console/) and run python3 provision_station_auth.py (or node provision-station-auth.mjs), then restart ./start.sh."
    ]
  }],
  fr: [{
    heading: "10. Configuration du mot de passe usine (Windows / Ubuntu / macOS)",
    paragraphs: [
      "Le module de test usine reste verrouillé (403/503) tant que station-auth.local.json n'est pas initialisé (6 caractères minimum, fichier local uniquement).",
      "Ubuntu / Linux (sans Node.js) : exécutez python3 provision_station_auth.py dans le dossier déployé (ex. ~/.local/share/mkb-ntn/factory), puis redémarrez le service ou ./start.sh.",
      "Windows : lancez setup-station-auth.bat (ou python3 provision_station_auth.py / node provision-station-auth.mjs). macOS : exécutez python3 provision_station_auth.py puis redémarrez ./start.sh."
    ]
  }],
  ru: [{
    heading: "10. Настройка пароля инженерного/заводского режима (Windows / Ubuntu / macOS)",
    paragraphs: [
      "Заводской модуль заблокирован (403/503), пока не создан локальный файл station-auth.local.json (минимум 6 символов, не добавлять в Git).",
      "Ubuntu / Linux (без Node.js): перейдите в каталог установки (например, ~/.local/share/mkb-ntn/factory) и выполните python3 provision_station_auth.py, затем перезапустите сервис или ./start.sh.",
      "Windows: запустите setup-station-auth.bat (или python3 provision_station_auth.py / node provision-station-auth.mjs). macOS: выполните python3 provision_station_auth.py и перезапустите ./start.sh."
    ]
  }],
  es: [{
    heading: "10. Configuración de contraseña de modo fábrica (Windows / Ubuntu / macOS)",
    paragraphs: [
      "El módulo de pruebas de fábrica permanece bloqueado (403/503) hasta generar station-auth.local.json localmente (mínimo 6 caracteres, no subir a Git).",
      "Ubuntu / Linux (sin Node.js): ejecute python3 provision_station_auth.py dentro de la carpeta desplegada (p. ej. ~/.local/share/mkb-ntn/factory) y reinicie el servicio o ./start.sh.",
      "Windows: ejecute setup-station-auth.bat (o python3 provision_station_auth.py / node provision-station-auth.mjs). macOS: ejecute python3 provision_station_auth.py y reinicie ./start.sh."
    ]
  }],
  ar: [{
    heading: "10. إعداد كلمة مرور وضع المصنع/الهندسة (Windows / Ubuntu / macOS)",
    paragraphs: [
      "يبقى وضع الاختبار المصنعي مقفلاً (403/503) حتى إنشاء الملف المحلي station-auth.local.json (6 أحرف على الأقل ولا يُرفع إلى Git).",
      "Ubuntu / Linux (بدون Node.js): انتقل إلى مجلد النشر (مثل ~/.local/share/mkb-ntn/factory) ونفّذ python3 provision_station_auth.py ثم أعد تشغيل الخدمة أو ./start.sh.",
      "Windows: شغّل setup-station-auth.bat (أو python3 provision_station_auth.py / node provision-station-auth.mjs). macOS: نفّذ python3 provision_station_auth.py ثم أعد تشغيل ./start.sh."
    ]
  }]
};

registerExtraGuideSections(code => FACTORY_PASSWORD_GUIDE[code] ?? FACTORY_PASSWORD_GUIDE.en);

const GATE_EN = {
  "🔒 工厂测试": "🔒 Factory Test",
  "工厂测试工位授权验证": "Factory Station Authorization",
  "请输入本工位配置的授权口令解锁并加载工厂测试模块：": "Enter the station password to unlock and load the factory test module:",
  "工位口令": "Station Password",
  "请输入授权口令": "Enter station password",
  "取消": "Cancel",
  "验证并进入": "Verify & Load",
  "口令不能为空": "Password is required",
  "口令错误": "Incorrect password",
  "剩余尝试次数": "Attempts left",
  "连续输错次数过多，已临时冻结": "Too many failed attempts; temporarily locked",
  "当前配置台正在执行升级或串口查询，请等待完成后再进入工厂测试。": "The console is busy with an update or serial query. Wait until it finishes before opening Factory Test.",
  "本工位尚未配置授权口令 (缺少 station-auth.local.json)，请先运行工位初始化脚本。": "Station password is not provisioned (missing station-auth.local.json). Run setup-station-auth.bat (Windows) or python3 provision_station_auth.py (Ubuntu/macOS).",
  "工位尚未配置授权口令": "Station password is not provisioned",
  "加载工厂测试模块失败": "Failed to load factory test module"
};

export function loadFactoryModule() {
  return Promise.resolve({
    initFactoryTest(bridge) {
      if (typeof document === "undefined") return null;
      const slot = document.getElementById("factoryEntrySlot");
      const mainConsole = document.getElementById("mainConsoleView");
      if (!slot || !mainConsole) return null;

      const getLang = () => {
        const raw = (document.getElementById("languageSelect")?.value || document.documentElement?.lang || "zh")
          .trim()
          .toLowerCase();
        return raw.startsWith("zh") ? "zh" : "en";
      };
      const tr = zh => (getLang() === "en" ? (GATE_EN[zh] ?? zh) : zh);
      let loadedController = null;
      let lockoutTimer = null;
      let lastErrorState = null;

      slot.hidden = false;
      const entryBtn = document.createElement("button");
      entryBtn.id = "factoryEntryButton";
      entryBtn.type = "button";
      entryBtn.style.cssText = "padding:6px 12px;border-radius:999px;border:1px solid #1d4ed8;background:#eff6ff;color:#1e40af;font-weight:700;cursor:pointer;";
      entryBtn.textContent = tr("🔒 工厂测试");
      slot.replaceChildren(entryBtn);

      const dialog = document.createElement("dialog");
      dialog.id = "factoryServerAuthDialog";
      dialog.style.cssText = "border:none;border-radius:12px;padding:0;max-width:420px;width:92vw;box-shadow:0 20px 40px rgba(15,23,42,0.28);";
      dialog.innerHTML = `
        <div style="padding:16px 20px;border-bottom:1px solid #e2e8f0;background:#f8fafc;border-radius:12px 12px 0 0">
          <h2 id="fGateTitle" style="margin:0;font-size:17px;color:#0f172a"></h2>
        </div>
        <form id="fGateForm" method="dialog" style="padding:18px 20px;display:grid;gap:12px">
          <p id="fGateDesc" style="margin:0;font-size:14px;color:#334e68"></p>
          <label style="display:grid;gap:6px;font-weight:600;font-size:13px">
            <span id="fGatePwdLabel"></span>
            <input id="fGatePwdInput" type="password" autocomplete="off" style="padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:14px">
          </label>
          <p id="fGateMsg" hidden style="margin:0;font-size:13px;color:#b83222;font-weight:600"></p>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px">
            <button id="fGateCancel" type="button" class="ghost"></button>
            <button id="fGateSubmit" type="submit" class="primary"></button>
          </div>
        </form>
      `;
      document.body.appendChild(dialog);

      const renderErrorState = () => {
        const msg = dialog.querySelector("#fGateMsg");
        if (!msg) return;
        if (!lastErrorState) {
          msg.hidden = true;
          msg.textContent = "";
          return;
        }
        msg.hidden = false;
        if (lastErrorState.kind === "locked") {
          msg.textContent = `${tr("连续输错次数过多，已临时冻结")} (${lastErrorState.remainingSeconds}s)`;
        } else if (lastErrorState.kind === "wrong_pwd") {
          msg.textContent = getLang() === "en"
            ? `${tr("口令错误")} (${tr("剩余尝试次数")}: ${lastErrorState.attemptsLeft})`
            : `${tr("口令错误")}（剩余尝试次数：${lastErrorState.attemptsLeft}）`;
        } else if (lastErrorState.kind === "load_error") {
          msg.textContent = `${tr("加载工厂测试模块失败")}: ${lastErrorState.detail}`;
        } else if (lastErrorState.kind === "key") {
          msg.textContent = tr(lastErrorState.key);
        } else {
          msg.textContent = lastErrorState.raw ?? "";
        }
      };

      const syncLabels = () => {
        entryBtn.textContent = tr("🔒 工厂测试");
        dialog.querySelector("#fGateTitle").textContent = tr("工厂测试工位授权验证");
        dialog.querySelector("#fGateDesc").textContent = tr("请输入本工位配置的授权口令解锁并加载工厂测试模块：");
        dialog.querySelector("#fGatePwdLabel").textContent = tr("工位口令");
        dialog.querySelector("#fGatePwdInput").placeholder = tr("请输入授权口令");
        dialog.querySelector("#fGateCancel").textContent = tr("取消");
        dialog.querySelector("#fGateSubmit").textContent = tr("验证并进入");
        renderErrorState();
      };
      syncLabels();
      if (typeof window !== "undefined") {
        window.addEventListener("ntn:languagechange", syncLabels);
      }

      const showErrorState = state => {
        lastErrorState = state;
        renderErrorState();
      };

      entryBtn.addEventListener("click", async () => {
        if (bridge.isConsoleBusy?.()) {
          window.alert(tr("当前配置台正在执行升级或串口查询，请等待完成后再进入工厂测试。"));
          return;
        }
        if (loadedController?.isUnlocked?.()) {
          loadedController.openView();
          return;
        }
        dialog.querySelector("#fGatePwdInput").value = "";
        showErrorState(null);
        dialog.querySelector("#fGateSubmit").disabled = false;
        try {
          const st = await fetch("/api/station-auth/status", { cache: "no-store" }).then(r => r.json());
          if (!st.provisioned) {
            showErrorState({
              kind: "raw",
              raw: getLang() === "en"
                ? GATE_EN["本工位尚未配置授权口令 (缺少 station-auth.local.json)，请先运行工位初始化脚本。"]
                : "本工位尚未配置授权口令 (缺少 station-auth.local.json)。Windows 运行 setup-station-auth.bat；Ubuntu/macOS 无需 Node，运行 python3 provision_station_auth.py。"
            });
            dialog.querySelector("#fGateSubmit").disabled = true;
          } else if (st.locked) {
            showErrorState({ kind: "locked", remainingSeconds: st.remainingSeconds });
            dialog.querySelector("#fGateSubmit").disabled = true;
          }
        } catch {
          // Fall back to direct login attempt below.
        }
        dialog.showModal();
        dialog.querySelector("#fGatePwdInput").focus();
      });

      dialog.querySelector("#fGateCancel").addEventListener("click", () => {
        if (lockoutTimer) clearInterval(lockoutTimer);
        dialog.close();
      });

      dialog.querySelector("#fGateForm").addEventListener("submit", async event => {
        event.preventDefault();
        const pwd = dialog.querySelector("#fGatePwdInput").value;
        dialog.querySelector("#fGatePwdInput").value = "";
        if (!pwd) {
          showErrorState({ kind: "key", key: "口令不能为空" });
          return;
        }
        const submitBtn = dialog.querySelector("#fGateSubmit");
        submitBtn.disabled = true;
        showErrorState(null);
        try {
          const resp = await fetch("/api/station-auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password: pwd })
          });
          const body = await resp.json().catch(() => ({}));
          if (!resp.ok || !body.ok) {
            if (resp.status === 503) {
              showErrorState(body.message ? { kind: "raw", raw: body.message } : { kind: "key", key: "工位尚未配置授权口令" });
            } else if (body.locked || resp.status === 429) {
              showErrorState({ kind: "locked", remainingSeconds: body.remainingSeconds ?? 60 });
            } else {
              showErrorState({ kind: "wrong_pwd", attemptsLeft: body.attemptsLeft ?? "?" });
            }
            return;
          }
          const mod = await (bridge.__importFactoryModule ? bridge.__importFactoryModule() : import("./factory-test.js"));
          let controller = loadedController;
          let createdFresh = false;
          if (!controller) {
            controller = mod.initFactoryTest(bridge, {
              preAuthorized: true,
              mountEntryButton: false,
              onServerLogout: () => fetch("/api/station-auth/logout", { method: "POST" }).catch(() => {})
            });
            createdFresh = true;
          } else {
            controller.unlockFromServer();
          }
          if (!controller?.openView) {
            throw new Error("Factory controller failed to initialize");
          }
          try {
            controller.openView();
          } catch (openErr) {
            if (createdFresh) {
              try { controller.dispose?.(); } catch {}
              loadedController = null;
            }
            throw openErr;
          }
          loadedController = controller;
          dialog.close();
        } catch (err) {
          const viewEl = document.getElementById("factoryTestView");
          if (viewEl) viewEl.hidden = true;
          mainConsole.hidden = false;
          showErrorState({ kind: "load_error", detail: String(err?.message ?? err) });
          if (!dialog.open) {
            try { dialog.showModal(); } catch {}
          }
        } finally {
          submitBtn.disabled = false;
        }
      });

      return { gateMounted: true };
    }
  });
}
