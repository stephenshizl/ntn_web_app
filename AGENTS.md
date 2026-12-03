# Repository Guidelines

## Project Structure

This repository contains the desktop browser console for configuring and updating the NTN terminal over Web Serial. The MCU firmware lives in a separate repository. `index.html` and `styles.css` define the interface. `src/app.js` coordinates the UI, `src/serial-client.js` manages the connection, and `src/protocol.js` handles AT commands and text logs. NTN and MCU updates use `src/ntn-upgrade*.js` and `src/mcu-ota.js`. Maintain Chinese and English strings in `src/i18n.js`.

## Run and Test

- `npm start` serves the console at `http://127.0.0.1:8765/`. Open it in desktop Chrome or Edge for Web Serial.
- On Windows, `start.bat` or `start.ps1` starts the Python server and opens the browser. Use `python start_server.py --port 0 --no-browser` to let Windows choose a free port without opening a tab.
- `npm test` runs the full suite with Node's built-in test runner. Use `node --test tests/ntn-upgrade.test.mjs` to run the NTN upgrade tests alone. The app needs no bundler or package dependencies.

## Coding and Testing

Use ES modules, two-space indentation in JavaScript, and four spaces in Python. Use camelCase for JavaScript functions and variables, and kebab-case for new JavaScript filenames. Match the surrounding formatting. Keep changes focused. Preserve functional symbols, device models, protocols, interfaces, dependencies, and paths during text edits.

Place tests in `tests/` as `*.test.mjs`. Add regression coverage for serial framing, retries, or UI state when those behaviors change. For hardware verification, record the browser, MCU protocol version, baud rate, and last confirmed stage. Report cache upload, flash readback, and post-reboot version verification separately.

## Commits and Pull Requests

Use concise Chinese commit subjects that describe the change, such as `修复 NTN 升级会话超时`. PRs should explain the user impact, list verification performed, and link the issue when available. Include screenshots for visible changes and note any MCU compatibility requirements.

Use `youyoutech` for project-owned attribution. Preserve third-party licenses and contributor credits. Omit tool and service attribution or generation notices. Keep credentials, firmware binaries, build outputs, caches, and editor state out of commits.
