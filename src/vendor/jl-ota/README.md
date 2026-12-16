# JieLi Bluetooth RCSP OTA JavaScript Dependency

- Upstream Repository: https://github.com/Jieli-Tech/WeChat-Mini-Program-OTA
- Release Tag / Commit: `v2.2.0` / `6db11194ba53e9f0caf08321bbbd683a7d904d60`
- License: Apache-2.0, see `LICENSE`.
- Files (unmodified upstream ESM distribution):
  - `jl_rcsp_2.2.0_ota.esm.js`: `58,969 B`, SHA-256 `E4FABC1F05175455437BFA35632D798DC678F58AD948079EE91B3FAA33681058`
  - `jl_ota_2.2.0_ota.esm.js`: `27,389 B`, SHA-256 `9654E157D98F152B01F007882F6BED74D62DDC64D1FAFFF3E8707321ECEF9E58`

These two pure ES module files implement JieLi RCSP device authentication, packet assembly, and single-bank / dual-bank `.ufw` upgrade state machines with zero `wx.`, `uni.`, or CommonJS `require` dependencies. Browser Web Bluetooth (`navigator.bluetooth`) GATT `0xAE00 / 0xAE01 / 0xAE02` transport is adapted in `src/bt-ble-ota.js`.
