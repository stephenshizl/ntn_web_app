// Copyright (c) 2026, youyoutech.
// SPDX-License-Identifier: Apache-2.0

import {
  Auth,
  BtDevice,
  CmdGetTargetInfo,
  ConnectState,
  OnRcspCallback,
  RcspImpl
} from "./vendor/jl-ota/jl_rcsp_2.2.0_ota.esm.js";
import {
  OTASdkVersion,
  OTAUpgradeCallback,
  OTAWrapper,
  OtaConfig,
  OtaError,
  UpgradeType,
  BluetoothDevice as JlOtaDevice
} from "./vendor/jl-ota/jl_ota_2.2.0_ota.esm.js";

export const BLE_RCSP_SERVICE = "0000ae00-0000-1000-8000-00805f9b34fb";
export const BLE_RCSP_WRITE = "0000ae01-0000-1000-8000-00805f9b34fb";
export const BLE_RCSP_NOTIFY = "0000ae02-0000-1000-8000-00805f9b34fb";
export const BLE_ADV_SERVICE_AF30 = 0xaf30;
export const BLE_ADV_SERVICE_AE00 = 0xae00;
export const JIELI_MANUFACTURER_ID = 0x05d6;

export const UFW_MIN_BYTES = 32;
export const UFW_MAX_BYTES = 4 * 1024 * 1024;
export const GATT_WRITE_QUEUE_CAP = 64 * 1024;
export const GATT_WRITE_TIMEOUT_MS = 8000;
export const BLE_HANDSHAKE_TIMEOUT_MS = 20000;
export const BLE_SESSION_DEADLINE_MS = 30 * 60 * 1000;

export const APPROVED_UFW_CATALOG = Object.freeze({
  "4f991a7be79cbbe2826bcd2b2bc576af556b7247f009ddc93a1cb78098eb906e": Object.freeze({
    product: "NTN-AC6323A",
    expectedVersion: "1.3.0.2",
    expectedVersionCode: 0x1302,
    compatibility: "full_ctrl2_and_factory_ae10",
    label: "AC6323A 标准固件 v1.3.0.2 (master/8e7ce59，兼容业务 CTRL2 与工位 AE10 令牌)"
  }),
  "8b8f25596f6d509c81a7e62de9675068ad323c26084c747323ffe1a555cc5470": Object.freeze({
    product: "NTN-AC6323A",
    expectedVersion: "1.3.0.2",
    expectedVersionCode: 0x1302,
    compatibility: "ctrl2_business_only_pre_ae10",
    label: "AC6323A 蓝牙 OTA 实测包 v1.3.0.2 (ba7bc38，兼容业务 CTRL2，早于工位 AE10 扩展)"
  }),
  "b7bc3c960c09d3fe0ed0c32ad657996e9474467dc11316262accb6f785c798c9": Object.freeze({
    product: "NTN-AC6323A",
    expectedVersion: "1.3.0.3",
    expectedVersionCode: 0x1303,
    compatibility: "ctrl2_v2_bridge_ota_and_raw_data",
    label: "AC6323A V2 桥接与无线升级标准固件 v1.3.0.3 (9cb8d3d，支持 CTRL2 V2 会话同步、蓝牙数传与 MCU/NTN 无线升级)"
  })
});

export const BLOCKED_HISTORICAL_UFW_CATALOG = Object.freeze({
  "0ac44298334cda953950e6f10110300189e21667a12c6f5f3c59e679469855b6":
    "该文件为 2026-10-26 历史离线编译包 (1.3.0.0，未撤回 USB 接管且未经实机准入)，仅作历史参考，已禁止导入刷写。",
  "51f3203fc2dbfc6a4065daabbbb2daae485f254e061e4d2c3c991340cd624fbf":
    "该文件为 2026-10-27 历史未准入候选包 (1.3.0.1，USB 二次下载未通过验收)，仅作历史参考，已禁止导入刷写。"
});

export function buildBleRequestFilters() {
  return {
    filters: [
      { namePrefix: "NTN" },
      { namePrefix: "JL" },
      { services: [BLE_ADV_SERVICE_AF30] },
      { services: [BLE_ADV_SERVICE_AE00] },
      { manufacturerData: [{ companyIdentifier: JIELI_MANUFACTURER_ID }] }
    ],
    optionalServices: [BLE_RCSP_SERVICE]
  };
}

export function buildBleRequestFiltersForCandidate(candidate = null) {
  if (candidate?.hasBleAdv === false && !String(candidate?.advertisedName ?? "").trim()) {
    return buildBleRequestFilters();
  }
  const name = String(candidate?.advertisedName ?? candidate?.name ?? "").trim();
  if (name) {
    return {
      filters: [{ name }],
      optionalServices: [BLE_RCSP_SERVICE]
    };
  }
  return buildBleRequestFilters();
}

export function wiredMatchesBleCandidate(wiredSerial = null, candidate = null) {
  if (!wiredSerial?.connected || !candidate) {
    return { matched: false, matchRule: "no_wired_serial" };
  }
  const wiredMac = normalizeMac(wiredSerial.mac);
  const candMac = normalizeMac(candidate.mac);
  if (wiredMac && candMac) {
    return wiredMac === candMac
      ? { matched: true, matchRule: "mac_exact" }
      : { matched: false, matchRule: "mac_mismatch" };
  }

  const wiredNames = [wiredSerial.appliedName, wiredSerial.desiredName]
    .map(v => String(v ?? "").trim().toLowerCase())
    .filter(Boolean);
  const candNames = [candidate.classicName, candidate.name]
    .map(v => String(v ?? "").trim().toLowerCase())
    .filter(Boolean);

  for (const wName of wiredNames) {
    for (const cName of candNames) {
      if (wName === cName) {
        return { matched: false, matchRule: "name_exact" };
      }
      if (
        (wName.startsWith(cName) && cName.length >= 12) ||
        (cName.startsWith(wName) && wName.length >= 12)
      ) {
        return { matched: false, matchRule: "name_prefix" };
      }
    }
  }
  return { matched: false, matchRule: "no_match" };
}

export function evaluateBleCandidateSelection({ wiredSerial = null, candidates = [] } = {}) {
  const wiredConnected = Boolean(wiredSerial?.connected);
  const wiredDisplayName = String(wiredSerial?.appliedName || wiredSerial?.desiredName || "").trim();
  const wiredMac = normalizeMac(wiredSerial?.mac);
  const wiredHasIdentity = Boolean(wiredDisplayName || wiredMac);
  const list = Array.isArray(candidates) ? candidates.filter(Boolean) : [];

  const annotated = list.map(cand => {
    const matchInfo = wiredConnected && wiredHasIdentity
      ? wiredMatchesBleCandidate(wiredSerial, cand)
      : { matched: false, matchRule: wiredConnected ? "wired_bt_identity_unknown" : "no_wired_serial" };
    const roleTag = matchInfo.matched
      ? "wired_match"
      : (matchInfo.matchRule === "mac_mismatch" ? "other_ntn" : "manual_candidate");
    const roleLabel = matchInfo.matched
      ? `电脑连接设备的蓝牙（${wiredDisplayName || wiredMac}）`
      : (roleTag === "other_ntn" ? "其他Ntn蓝牙" : "待手动确认的 NTN 蓝牙");
    return {
      ...cand,
      isWiredMatch: matchInfo.matched,
      matchRule: matchInfo.matchRule,
      roleTag,
      roleLabel
    };
  });

  annotated.sort((a, b) => {
    if (a.isWiredMatch !== b.isWiredMatch) return a.isWiredMatch ? -1 : 1;
    const authCmp = Number(Boolean(b.browserAuthorized)) - Number(Boolean(a.browserAuthorized));
    if (authCmp !== 0) return authCmp;
    return (Number(b.rssi) || -127) - (Number(a.rssi) || -127);
  });

  const matchedCandidates = annotated.filter(item => item.isWiredMatch);
  const otherCandidates = annotated.filter(item => !item.isWiredMatch);
  const matchedCandidate = matchedCandidates[0] ?? null;

  if (!wiredConnected) {
    return {
      wiredConnected: false,
      wiredDisplayName: "",
      wiredMac: "",
      canAutoSelect: false,
      requiresUserConfirmation: true,
      reason: "no_wired_serial",
      matchedCandidate: null,
      matchedCandidates: [],
      otherCandidates: annotated,
      annotatedCandidates: annotated,
      message: annotated.length > 0
        ? `未连接有线串口，无法自动寻找对应的蓝牙；已发现 ${annotated.length} 台 NTN 蓝牙，请人工确认选择目标。`
        : "未连接有线串口，无法自动寻找对应的蓝牙，请点击手动选择或确保目标终端已上电广播。"
    };
  }

  if (!wiredHasIdentity) {
    return {
      wiredConnected: true,
      wiredDisplayName: "",
      wiredMac: "",
      canAutoSelect: false,
      requiresUserConfirmation: true,
      reason: "wired_bt_identity_unknown",
      matchedCandidate: null,
      matchedCandidates: [],
      otherCandidates: annotated,
      annotatedCandidates: annotated,
      message: "已连接有线串口，但尚未读取到该串口设备的蓝牙名称/MAC，无法自动匹配；请点击读取串口蓝牙名称或从列表手动确认。"
    };
  }

  const wiredLabel = wiredDisplayName
    ? `${wiredDisplayName}${wiredMac ? ` (${wiredMac})` : ""}`
    : wiredMac;

  if (annotated.length === 0) {
    return {
      wiredConnected: true,
      wiredDisplayName,
      wiredMac,
      canAutoSelect: false,
      requiresUserConfirmation: true,
      reason: "no_candidates_found",
      matchedCandidate: null,
      matchedCandidates: [],
      otherCandidates: [],
      annotatedCandidates: [],
      message: `当前连接串口设备的蓝牙为 ${wiredLabel}，但本次未扫描到附近的 NTN BLE 广播，请确认终端上电状态或使用浏览器选择器手动挑选。`
    };
  }

  if (matchedCandidates.length === 1 && otherCandidates.length === 0 && matchedCandidate.hasBleAdv) {
    return {
      wiredConnected: true,
      wiredDisplayName,
      wiredMac,
      canAutoSelect: true,
      requiresUserConfirmation: true,
      reason: "single_wired_match",
      matchedCandidate,
      matchedCandidates,
      otherCandidates,
      annotatedCandidates: annotated,
      message: `已按地址匹配当前串口设备蓝牙【${wiredLabel}】，请确认连接后读取版本。`
    };
  }

  if (matchedCandidates.length >= 1 && otherCandidates.length >= 1) {
    return {
      wiredConnected: true,
      wiredDisplayName,
      wiredMac,
      canAutoSelect: false,
      requiresUserConfirmation: true,
      reason: "multiple_ntn_devices_found",
      matchedCandidate,
      matchedCandidates,
      otherCandidates,
      annotatedCandidates: annotated,
      message: `当前连接串口设备的蓝牙为【${wiredLabel}】，同时搜索到 ${otherCandidates.length} 台其他 NTN 蓝牙设备。请在下方列表确认要升级哪台设备（也可放弃升级串口设备，改选其他 NTN 蓝牙）。`
    };
  }

  if (matchedCandidates.length > 0) {
    return {
      wiredConnected: true,
      wiredDisplayName,
      wiredMac,
      canAutoSelect: false,
      requiresUserConfirmation: true,
      reason: "multiple_ntn_devices_found",
      matchedCandidate,
      matchedCandidates,
      otherCandidates,
      annotatedCandidates: annotated,
      message: `当前连接串口设备的蓝牙为【${wiredLabel}】，请从下方列表人工确认目标设备。`
    };
  }

  return {
    wiredConnected: true,
    wiredDisplayName,
    wiredMac,
    canAutoSelect: false,
    requiresUserConfirmation: true,
    reason: "wired_not_found_other_ntn_present",
    matchedCandidate: null,
    matchedCandidates: [],
    otherCandidates,
    annotatedCandidates: annotated,
    message: `当前连接串口设备的蓝牙为【${wiredLabel}】，本次未在 BLE 广播中发现该串口设备，但搜索到 ${otherCandidates.length} 台其他 NTN 蓝牙；如需升级其他蓝牙设备，请在列表确认选择。`
  };
}

export async function sha256Hex(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await crypto.subtle.digest("SHA-256", view);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

export function isPlaceholderMac(mac) {
  if (typeof mac !== "string") return false;
  const hex = mac.replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
  if (hex.length !== 12) return false;
  return hex === "000000000000" || hex === "FFFFFFFFFFFF";
}

export function normalizeMac(mac) {
  if (typeof mac !== "string") return "";
  const hex = mac.replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
  if (hex.length !== 12) return "";
  if (hex === "000000000000" || hex === "FFFFFFFFFFFF") return "";
  return hex.match(/.{2}/g).join(":");
}

export function reverseMacBytes(mac) {
  const norm = normalizeMac(mac);
  if (!norm) return "";
  return norm.split(":").reverse().join(":");
}

export function deriveAc6323aLoaderBleMac(mac) {
  const norm = normalizeMac(mac);
  if (!norm) return "";
  const parts = norm.split(":");
  const last = (Number.parseInt(parts[5], 16) + 1) & 0xff;
  parts[5] = last.toString(16).toUpperCase().padStart(2, "0");
  return normalizeMac(parts.join(":"));
}

export function formatRscpVersionCode(versionCode) {
  const code = Number(versionCode) || 0;
  if (code <= 0 || code > 0xffff) return "";
  const n3 = (code >>> 12) & 0x0f;
  const n2 = (code >>> 8) & 0x0f;
  const n1 = (code >>> 4) & 0x0f;
  const n0 = code & 0x0f;
  return `${n3}.${n2}.${n1}.${n0}`;
}

export function normalizeTargetVersion(rawVersionName, rawVersionCode, isMandatoryUpgrade = false) {
  const code = Number(rawVersionCode) > 0 ? Number(rawVersionCode) : 0;
  const rawTrimmed = String(rawVersionName ?? "").trim();
  if (isMandatoryUpgrade) {
    return {
      versionName: "RECOVERY_LOADER",
      rawVersionName: rawTrimmed,
      versionCode: code,
      versionKnown: false,
      displayVersion: "RECOVERY_LOADER"
    };
  }
  const invalidPlaceholder =
    !rawTrimmed ||
    /^0x0+$/i.test(rawTrimmed) ||
    rawTrimmed === "RECOVERY_LOADER";
  const cleanName = invalidPlaceholder ? "" : rawTrimmed.replace(/^v_?(?=\d+\.)/i, "");
  const versionKnown = Boolean(cleanName || code > 0);
  const displayVersion = cleanName || (code > 0 ? formatRscpVersionCode(code) || `0x${code.toString(16)}` : "未知");
  return {
    versionName: cleanName,
    rawVersionName: rawTrimmed,
    versionCode: code,
    versionKnown,
    displayVersion
  };
}

export function evaluateTargetCorrelation({
  baseline = null,
  candidate = null,
  reconnectInfo = null,
  mode = "loader"
} = {}) {
  const expectedEdr = normalizeMac(baseline?.edrAddr) || normalizeMac(reconnectInfo?.deviceSppMac);
  const expectedBle = normalizeMac(baseline?.bleAddr);
  const sdkReconnectBle = normalizeMac(reconnectInfo?.deviceBleMac);
  const expectedVid = Number(baseline?.vid) || 0;
  const expectedPid = Number(baseline?.pid) || 0;

  const candEdr = normalizeMac(candidate?.edrAddr);
  const candBle = normalizeMac(candidate?.bleAddr);
  const candVid = Number(candidate?.vid) || 0;
  const candPid = Number(candidate?.pid) || 0;

  const placeholderFields = [];
  if (isPlaceholderMac(baseline?.rawEdrAddr ?? baseline?.edrAddr)) placeholderFields.push("baseline.edrAddr");
  if (isPlaceholderMac(baseline?.rawBleAddr ?? baseline?.bleAddr)) placeholderFields.push("baseline.bleAddr");
  if (isPlaceholderMac(reconnectInfo?.deviceSppMac)) placeholderFields.push("reconnectInfo.deviceSppMac");
  if (isPlaceholderMac(reconnectInfo?.deviceBleMac)) placeholderFields.push("reconnectInfo.deviceBleMac");
  if (isPlaceholderMac(candidate?.rawEdrAddr ?? candidate?.edrAddr)) placeholderFields.push("candidate.edrAddr");
  if (isPlaceholderMac(candidate?.rawBleAddr ?? candidate?.bleAddr)) placeholderFields.push("candidate.bleAddr");

  const missingFields = [];
  if (!expectedEdr) missingFields.push("baseline.edrAddr");
  if (!expectedBle && !sdkReconnectBle) missingFields.push("baseline.bleAddr");
  if (!candEdr) missingFields.push("candidate.edrAddr");
  if (!candBle) missingFields.push("candidate.bleAddr");

  if (
    (expectedVid > 0 && candVid > 0 && expectedVid !== candVid) ||
    (expectedPid > 0 && candPid > 0 && expectedPid !== candPid)
  ) {
    return {
      status: "conflict",
      reason: "vid_pid_mismatch",
      identitySource: "vid_pid_conflict",
      sameBoardProof: null,
      heuristicClue: "",
      expectedEdr,
      expectedBle,
      sdkReconnectBle,
      candidateEdr: candEdr,
      candidateBle: candBle,
      missingFields,
      placeholderFields
    };
  }

  const candEdrByteReversed = Boolean(
    mode === "loader" &&
    candidate?.isMandatoryUpgrade === true &&
    expectedEdr &&
    candEdr &&
    candEdr === reverseMacBytes(expectedEdr)
  );

  if (expectedEdr && candEdr && candEdr !== expectedEdr && !candEdrByteReversed) {
    return {
      status: "conflict",
      reason: "edr_mismatch",
      identitySource: "edr_conflict",
      sameBoardProof: null,
      heuristicClue: "",
      expectedEdr,
      expectedBle,
      sdkReconnectBle,
      candidateEdr: candEdr,
      candidateBle: candBle,
      missingFields,
      placeholderFields
    };
  }

  const plus1FromEdr = expectedEdr ? deriveAc6323aLoaderBleMac(expectedEdr) : "";
  const plus1FromBle = expectedBle ? deriveAc6323aLoaderBleMac(expectedBle) : "";
  const isPlus1Clue = Boolean(
    mode === "loader" &&
    candBle &&
    ((plus1FromEdr && candBle === plus1FromEdr) || (plus1FromBle && candBle === plus1FromBle))
  );

  if (mode === "post_reboot") {
    if (expectedBle && candBle && candBle !== expectedBle) {
      return {
        status: "conflict",
        reason: "ble_mismatch",
        identitySource: "ble_conflict",
        sameBoardProof: null,
        heuristicClue: "",
        expectedEdr,
        expectedBle,
        sdkReconnectBle,
        candidateEdr: candEdr,
        candidateBle: candBle,
        missingFields,
        placeholderFields
      };
    }
  } else {
    if (sdkReconnectBle && candBle && candBle !== sdkReconnectBle) {
      return {
        status: "conflict",
        reason: "ble_mismatch",
        identitySource: "ble_conflict",
        sameBoardProof: null,
        heuristicClue: "",
        expectedEdr,
        expectedBle,
        sdkReconnectBle,
        candidateEdr: candEdr,
        candidateBle: candBle,
        missingFields,
        placeholderFields
      };
    }
    if (!sdkReconnectBle && expectedBle && candBle && candBle !== expectedBle && !isPlus1Clue) {
      return {
        status: "conflict",
        reason: "ble_mismatch",
        identitySource: "ble_conflict",
        sameBoardProof: null,
        heuristicClue: "",
        expectedEdr,
        expectedBle,
        sdkReconnectBle,
        candidateEdr: candEdr,
        candidateBle: candBle,
        missingFields,
        placeholderFields
      };
    }
  }

  if (expectedEdr && candEdr && candEdr === expectedEdr) {
    return {
      status: "matched",
      reason: "ok",
      identitySource: "edr_exact",
      sameBoardProof: {
        rule: "edr_exact",
        baselineField: "edrAddr",
        baselineValue: expectedEdr,
        candidateField: "edrAddr",
        candidateValue: candEdr
      },
      heuristicClue: "",
      expectedEdr,
      expectedBle,
      sdkReconnectBle,
      candidateEdr: candEdr,
      candidateBle: candBle,
      missingFields,
      placeholderFields
    };
  }

  if (sdkReconnectBle && candBle && candBle === sdkReconnectBle) {
    return {
      status: "matched",
      reason: "ok",
      identitySource: "sdk_reconnect_ble_exact",
      sameBoardProof: {
        rule: "sdk_reconnect_ble_exact",
        baselineField: "reconnectInfo.deviceBleMac",
        baselineValue: sdkReconnectBle,
        candidateField: "bleAddr",
        candidateValue: candBle
      },
      heuristicClue: candEdrByteReversed
        ? "ac6323a_loader_edr_byte_reversed"
        : (isPlus1Clue ? "ac6323a_last_byte_plus1_clue" : ""),
      normalizedCandidateEdr: candEdrByteReversed ? expectedEdr : candEdr,
      expectedEdr,
      expectedBle,
      sdkReconnectBle,
      candidateEdr: candEdr,
      candidateBle: candBle,
      missingFields,
      placeholderFields
    };
  }

  if (expectedBle && candBle && candBle === expectedBle) {
    return {
      status: "matched",
      reason: "ok",
      identitySource: "ble_exact",
      sameBoardProof: {
        rule: "ble_exact",
        baselineField: "bleAddr",
        baselineValue: expectedBle,
        candidateField: "bleAddr",
        candidateValue: candBle
      },
      heuristicClue: candEdrByteReversed ? "ac6323a_loader_edr_byte_reversed" : "",
      normalizedCandidateEdr: candEdrByteReversed ? expectedEdr : candEdr,
      expectedEdr,
      expectedBle,
      sdkReconnectBle,
      candidateEdr: candEdr,
      candidateBle: candBle,
      missingFields,
      placeholderFields
    };
  }

  if (candEdrByteReversed) {
    return {
      status: "ambiguous",
      reason: "loader_edr_byte_reversed_unverified",
      identitySource: "loader_edr_byte_reversed_clue",
      sameBoardProof: null,
      heuristicClue: "ac6323a_loader_edr_byte_reversed",
      normalizedCandidateEdr: expectedEdr,
      expectedEdr,
      expectedBle,
      sdkReconnectBle,
      candidateEdr: candEdr,
      candidateBle: candBle,
      missingFields,
      placeholderFields
    };
  }

  const heuristicClue = isPlus1Clue
    ? (plus1FromEdr && candBle === plus1FromEdr ? "ac6323a_loader_plus1_from_edr_clue" : "ac6323a_loader_plus1_from_ble_clue")
    : "";

  return {
    status: "ambiguous",
    reason: (!expectedEdr && !expectedBle && !sdkReconnectBle) ? "missing_baseline_identity" : "uncorrelated_address_types",
    identitySource: "unverified",
    sameBoardProof: null,
    heuristicClue,
    expectedEdr,
    expectedBle,
    sdkReconnectBle,
    candidateEdr: candEdr,
    candidateBle: candBle,
    missingFields,
    placeholderFields
  };
}

export function resolveFirmwareReleaseMetadata(
  sha256,
  releaseManifest = null,
  customCatalog = null,
  confirmedCatalog = null
) {
  const lowerHash = String(sha256 || "").toLowerCase();
  const blockedReason = BLOCKED_HISTORICAL_UFW_CATALOG[lowerHash];
  if (blockedReason) {
    throw new Error(blockedReason);
  }

  const confirmedEntry = confirmedCatalog?.get?.(lowerHash) ?? null;
  if (confirmedEntry && !releaseManifest) {
    return {
      approved: true,
      metadataBound: true,
      metadataSource: confirmedEntry.metadataSource,
      product: confirmedEntry.product,
      expectedVersion: confirmedEntry.expectedVersion,
      expectedVersionCode: confirmedEntry.expectedVersionCode,
      compatibility: confirmedEntry.compatibility,
      label: confirmedEntry.label
    };
  }

  const builtinEntry = APPROVED_UFW_CATALOG[lowerHash] ?? null;
  if (builtinEntry) {
    if (releaseManifest && typeof releaseManifest === "object") {
      const manifestHash = String(releaseManifest.sha256 ?? releaseManifest.approvedSha256 ?? "").trim().toLowerCase();
      if (manifestHash && manifestHash !== lowerHash) {
        throw new Error(
          `固件包 SHA-256 (${lowerHash}) 与发布清单登记的哈希 (${manifestHash}) 不一致，已拒绝载入`
        );
      }
      const product = String(releaseManifest.product ?? "NTN-AC6323A").trim();
      const rawExpectedVer = String(releaseManifest.expectedVersion ?? "").trim();
      const expectedVer = /^0x0+$/i.test(rawExpectedVer) ? "" : rawExpectedVer;
      const expectedCode = Number(releaseManifest.expectedVersionCode) > 0
        ? Number(releaseManifest.expectedVersionCode)
        : null;
      if (
        (product && product !== builtinEntry.product) ||
        (expectedVer && expectedVer !== builtinEntry.expectedVersion) ||
        (expectedCode !== null && expectedCode !== builtinEntry.expectedVersionCode)
      ) {
        throw new Error(
          `发布清单条目 (${lowerHash.slice(0, 12)}…) 声明的目标产品/版本与内置批准基准 (v${builtinEntry.expectedVersion}) 冲突，已拒绝`
        );
      }
    }
    return {
      approved: true,
      metadataBound: true,
      metadataSource: "builtin_release_catalog",
      product: builtinEntry.product,
      expectedVersion: builtinEntry.expectedVersion,
      expectedVersionCode: builtinEntry.expectedVersionCode,
      compatibility: builtinEntry.compatibility,
      label: builtinEntry.label
    };
  }

  if (releaseManifest && typeof releaseManifest === "object") {
    const manifestHash = String(releaseManifest.sha256 ?? releaseManifest.approvedSha256 ?? "").trim().toLowerCase();
    if (manifestHash && manifestHash !== lowerHash) {
      throw new Error(
        `固件包 SHA-256 (${lowerHash}) 与发布清单登记的哈希 (${manifestHash}) 不一致，已拒绝载入`
      );
    }
    const product = String(releaseManifest.product ?? "NTN-AC6323A").trim();
    if (product && product !== "NTN-AC6323A") {
      throw new Error(`固件发布清单适用产品 "${product}" 与当前蓝牙芯片目标 (NTN-AC6323A) 不匹配`);
    }
    const rawExpectedVer = String(releaseManifest.expectedVersion ?? "").trim();
    const expectedVer = /^0x0+$/i.test(rawExpectedVer) ? "" : rawExpectedVer;
    const expectedCode = Number(releaseManifest.expectedVersionCode) > 0
      ? Number(releaseManifest.expectedVersionCode)
      : null;
    if (!expectedVer && expectedCode === null) {
      throw new Error("所提供的固件发布清单缺少有效的目标版本号 (expectedVersion / expectedVersionCode)");
    }
    return {
      approved: false,
      metadataBound: true,
      metadataSource: "user_imported_manifest",
      product: product || "NTN-AC6323A",
      expectedVersion: expectedVer,
      expectedVersionCode: expectedCode,
      compatibility: String(releaseManifest.compatibility ?? "manifest_declared"),
      label: String(releaseManifest.label ?? `本地清单声明 v${expectedVer || formatRscpVersionCode(expectedCode)}`)
    };
  }

  const customEntry = customCatalog?.get?.(lowerHash) ?? null;
  if (customEntry) {
    return {
      approved: false,
      metadataBound: true,
      metadataSource: "user_imported_manifest",
      product: customEntry.product,
      expectedVersion: customEntry.expectedVersion,
      expectedVersionCode: customEntry.expectedVersionCode,
      compatibility: customEntry.compatibility,
      label: customEntry.label
    };
  }

  return {
    approved: false,
    metadataBound: false,
    metadataSource: "none",
    product: "",
    expectedVersion: "",
    expectedVersionCode: null,
    compatibility: "unverified_local_file",
    label: ""
  };
}

export async function validateUfwFirmware(
  fileName,
  arrayBuffer,
  releaseManifest = null,
  customCatalog = null,
  confirmedCatalog = null
) {
  if (
    typeof fileName !== "string" ||
    !fileName.toLowerCase().endsWith(".ufw") ||
    fileName.includes("\0") ||
    fileName.includes("/") ||
    fileName.includes("\\")
  ) {
    throw new Error("蓝牙固件必须是 .ufw 格式文件（MCU 与 NTN 固件请勿在此处导入）");
  }
  const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  if (bytes.byteLength < UFW_MIN_BYTES || bytes.byteLength > UFW_MAX_BYTES) {
    throw new Error(`无效的 .ufw 文件大小 (${bytes.byteLength} B)，允许范围 32 B ~ 4 MiB`);
  }
  const copy = bytes.slice();
  const sha256 = await sha256Hex(copy);
  const meta = resolveFirmwareReleaseMetadata(sha256, releaseManifest, customCatalog, confirmedCatalog);
  return {
    name: fileName,
    size: copy.byteLength,
    sha256,
    bytes: copy,
    ...meta
  };
}

export function isUncommittedAttLengthError(error) {
  if (!error || error?.code === "BLE_WRITE_TIMEOUT") return false;
  if (error?.code === "ATT_LENGTH_EXCEEDED") return true;
  const msg = String(error?.message ?? error ?? "");
  return /mtu|attribute value length|invalid attribute length|value too long|length.*exceed|exceed.*length|data size|buffer.*too.*large|pack.*too.*long/i.test(msg);
}

export class BleSerialWriteQueue {
  constructor({
    maxBufferedBytes = GATT_WRITE_QUEUE_CAP,
    writeTimeoutMs = GATT_WRITE_TIMEOUT_MS,
    onFatalFailure = null
  } = {}) {
    this.maxBufferedBytes = maxBufferedBytes;
    this.writeTimeoutMs = writeTimeoutMs;
    this.onFatalFailure = onFatalFailure;
    this.chunks = [];
    this.bufferedBytes = 0;
    this.draining = false;
    this.closed = false;
    this.frozen = false;
    this.failureKind = "";
    this.failureError = null;
    this.chunkLimit = 20;
    this.inFlightCount = 0;
    this.peakInFlightCount = 0;
    this.packetsSent = 0;
    this.bytesSent = 0;
    this.retries = 0;
    this.fallback20BTriggers = 0;
    this.writeTimeouts = 0;
    this.writeErrors = 0;
  }

  setChunkLimit(bytes) {
    if (this.frozen || this.closed) return;
    this.chunkLimit = Math.max(20, Math.min(244, Number(bytes) || 20));
  }

  snapshotStats() {
    return {
      packetsSent: this.packetsSent,
      bytesSent: this.bytesSent,
      retries: this.retries,
      fallback20BTriggers: this.fallback20BTriggers,
      writeTimeouts: this.writeTimeouts,
      writeErrors: this.writeErrors,
      peakInFlightCount: this.peakInFlightCount,
      frozen: this.frozen,
      failureKind: this.failureKind
    };
  }

  rejectQueuedItems(error) {
    for (const item of this.chunks.splice(0)) {
      item.reject(error);
    }
    this.bufferedBytes = 0;
  }

  freeze(error, kind = "write_error") {
    if (this.frozen) return;
    this.frozen = true;
    this.closed = true;
    this.failureKind = kind;
    this.failureError = error;
    if (kind === "timeout") {
      this.writeTimeouts += 1;
    } else {
      this.writeErrors += 1;
    }
    this.rejectQueuedItems(error);
    if (typeof this.onFatalFailure === "function") {
      try {
        this.onFatalFailure(error, { kind, stats: this.snapshotStats() });
      } catch {
        // Never throw from fatal notification hook.
      }
    }
  }

  clear(reason = "BLE GATT 写队列已清空") {
    this.closed = true;
    this.frozen = true;
    if (!this.failureKind) {
      this.failureKind = "cleared";
    }
    this.rejectQueuedItems(new Error(reason));
  }

  enqueue(payload, writeFn) {
    if (this.closed || this.frozen) {
      return Promise.reject(this.failureError ?? new Error("BLE GATT 通道已关闭或已冻结"));
    }
    const bytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
    if (bytes.byteLength === 0) {
      return Promise.resolve([]);
    }
    if (this.bufferedBytes + bytes.byteLength > this.maxBufferedBytes) {
      return Promise.reject(new Error("BLE GATT 发送缓冲已满 (64 KiB)"));
    }
    const sliceLen = this.chunkLimit;
    const promises = [];
    for (let offset = 0; offset < bytes.byteLength; offset += sliceLen) {
      const slice = bytes.slice(offset, Math.min(bytes.byteLength, offset + sliceLen));
      this.bufferedBytes += slice.byteLength;
      promises.push(new Promise((resolve, reject) => {
        this.chunks.push({ slice, writeFn, resolve, reject });
      }));
    }
    void this.drain();
    return Promise.all(promises);
  }

  async drain() {
    if (this.draining || this.closed || this.frozen) return;
    this.draining = true;
    try {
      while (!this.closed && !this.frozen && this.chunks.length > 0) {
        const current = this.chunks.shift();
        this.bufferedBytes = Math.max(0, this.bufferedBytes - current.slice.byteLength);

        try {
          await this.executeSingleSlice(current.slice, current.writeFn);
          current.resolve();
        } catch (err) {
          // Only when the error is a deterministic uncommitted ATT length limit on a >20B slice
          // may we downgrade to 20-byte safe ATT writes. Timeouts (unknown outcome) or arbitrary
          // GATT failures freeze the queue immediately with zero retries and zero subsequent slices.
          if (
            !this.closed &&
            !this.frozen &&
            current.slice.byteLength > 20 &&
            isUncommittedAttLengthError(err)
          ) {
            this.chunkLimit = 20;
            this.retries += 1;
            this.fallback20BTriggers += 1;
            try {
              for (let off = 0; off < current.slice.byteLength; off += 20) {
                if (this.closed || this.frozen) {
                  throw this.failureError ?? new Error("BLE GATT 写队列已关闭");
                }
                const sub = current.slice.subarray(off, Math.min(current.slice.byteLength, off + 20));
                await this.executeSingleSlice(sub, current.writeFn);
              }
              current.resolve();
              continue;
            } catch (subErr) {
              const kind = subErr?.code === "BLE_WRITE_TIMEOUT" ? "timeout" : "partial_fallback_error";
              this.freeze(subErr, kind);
              current.reject(subErr);
              break;
            }
          }

          const kind = err?.code === "BLE_WRITE_TIMEOUT" ? "timeout" : "write_error";
          this.freeze(err, kind);
          current.reject(err);
          break;
        }
      }
    } finally {
      this.draining = false;
    }
  }

  async executeSingleSlice(slice, writeFn) {
    if (this.closed || this.frozen) {
      throw this.failureError ?? new Error("BLE GATT 写队列已冻结");
    }
    if (this.inFlightCount > 0) {
      const overlapErr = new Error("BLE GATT 写操作存在未决在途请求，已冻结防并发重叠");
      this.freeze(overlapErr, "concurrent_guard");
      throw overlapErr;
    }
    this.inFlightCount += 1;
    this.peakInFlightCount = Math.max(this.peakInFlightCount, this.inFlightCount);

    let settled = false;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const timeoutErr = new Error(`BLE GATT 写入响应超时 (${this.writeTimeoutMs} ms)，结果未知，已冻结当前通道`);
        timeoutErr.code = "BLE_WRITE_TIMEOUT";
        this.freeze(timeoutErr, "timeout");
        reject(timeoutErr);
      }, this.writeTimeoutMs);

      let writePromise;
      try {
        writePromise = Promise.resolve(writeFn(slice));
      } catch (syncErr) {
        clearTimeout(timer);
        this.inFlightCount = Math.max(0, this.inFlightCount - 1);
        settled = true;
        reject(syncErr);
        return;
      }

      writePromise.then(
        val => {
          clearTimeout(timer);
          this.inFlightCount = Math.max(0, this.inFlightCount - 1);
          if (settled || this.frozen || this.closed) {
            if (!settled) {
              settled = true;
              reject(this.failureError ?? new Error("BLE GATT 通道在写入完成前已关闭"));
            }
            return;
          }
          settled = true;
          this.packetsSent += 1;
          this.bytesSent += slice.byteLength;
          resolve(val);
        },
        err => {
          clearTimeout(timer);
          this.inFlightCount = Math.max(0, this.inFlightCount - 1);
          if (settled) return;
          settled = true;
          reject(err);
        }
      );
    });
  }
}

function bytesToHexLower(bytes) {
  const view = bytes instanceof Uint8Array
    ? bytes
    : (ArrayBuffer.isView(bytes)
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new Uint8Array(bytes));
  let out = "";
  for (let i = 0; i < view.byteLength; i += 1) {
    out += view[i].toString(16).padStart(2, "0");
  }
  return out;
}

function hexToUint8Array(hex) {
  const clean = String(hex ?? "").trim();
  if (!clean || (clean.length & 1) !== 0) return new Uint8Array(0);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.byteLength; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

export class HostWinRtBleDevice {
  constructor({
    mac,
    name = "",
    baseUrl = "",
    fetchFn = typeof fetch === "function" ? fetch.bind(globalThis) : null,
    EventSourceCtor = typeof EventSource === "function" ? EventSource : null
  } = {}) {
    const normMac = normalizeMac(mac);
    if (!normMac) {
      throw new Error(`无效的目标蓝牙 MAC 地址: ${mac ?? ""}`);
    }
    this.mac = normMac;
    this.id = `host-winrt:${normMac}`;
    this.name = String(name || `NTN-${normMac.replace(/:/g, "")}`).trim();
    this.isHostBridge = true;
    this._baseUrl = String(baseUrl || "").replace(/\/+$/, "");
    this._fetchFn = fetchFn;
    this._EventSourceCtor = EventSourceCtor;
    this._disconnectListeners = new Set();
    this._notifyListeners = new Set();
    this._sessionId = "";
    this._eventSource = null;
    this._pollTimer = null;
    this._pollInFlight = false;
    this._writeProps = { write: false, writeWithoutResponse: true };
    this._notifyValue = null;

    const self = this;
    this.gatt = {
      connected: false,
      device: self,
      async connect() {
        if (typeof self._fetchFn !== "function") {
          throw new Error("当前环境缺少 fetch 接口，无法调用本机 BLE 直连服务");
        }
        self._stopStreams();
        const res = await self._fetchFn(`${self._baseUrl}/api/bt/ble/connect`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mac: self.mac }),
          cache: "no-store"
        });
        const data = await res.json();
        if (!res.ok || !data?.ok || !data?.sessionId) {
          throw new Error(String(data?.error || `本机 BLE 直连 ${self.mac} 失败`));
        }
        self._sessionId = String(data.sessionId);
        if (data.name) {
          self.name = String(data.name).trim() || self.name;
        }
        self._writeProps = {
          write: Boolean(data.write),
          writeWithoutResponse: data.writeWithoutResponse !== false
        };
        this.connected = true;
        self._startStreams();
        return this;
      },
      disconnect() {
        const sid = self._sessionId;
        self._sessionId = "";
        this.connected = false;
        self._stopStreams();
        if (sid && typeof self._fetchFn === "function") {
          return self._fetchFn(`${self._baseUrl}/api/bt/ble/disconnect`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId: sid }),
            cache: "no-store"
          }).catch(() => {});
        }
        return Promise.resolve();
      },
      async getPrimaryService(serviceUuid) {
        if (!this.connected || !self._sessionId) {
          throw new Error("BLE GATT 未连接");
        }
        if (String(serviceUuid).toLowerCase() !== BLE_RCSP_SERVICE) {
          throw new Error(`不支持的 BLE 服务 UUID: ${serviceUuid}`);
        }
        return {
          uuid: BLE_RCSP_SERVICE,
          async getCharacteristic(charUuid) {
            const lower = String(charUuid).toLowerCase();
            if (lower === BLE_RCSP_WRITE) {
              return {
                uuid: BLE_RCSP_WRITE,
                properties: { ...self._writeProps },
                writeValueWithoutResponse: slice => self._writeCharacteristic(slice, true),
                writeValueWithResponse: slice => self._writeCharacteristic(slice, false),
                writeValue: slice => self._writeCharacteristic(slice, self._writeProps.writeWithoutResponse)
              };
            }
            if (lower === BLE_RCSP_NOTIFY) {
              return {
                uuid: BLE_RCSP_NOTIFY,
                properties: { notify: true },
                get value() {
                  return self._notifyValue;
                },
                addEventListener(type, fn) {
                  if (type === "characteristicvaluechanged" && typeof fn === "function") {
                    self._notifyListeners.add(fn);
                  }
                },
                removeEventListener(type, fn) {
                  if (type === "characteristicvaluechanged") {
                    self._notifyListeners.delete(fn);
                  }
                },
                async startNotifications() {
                  return this;
                }
              };
            }
            throw new Error(`不支持的 BLE 特征 UUID: ${charUuid}`);
          }
        };
      }
    };
  }

  addEventListener(type, fn) {
    if (type === "gattserverdisconnected" && typeof fn === "function") {
      this._disconnectListeners.add(fn);
    }
  }

  removeEventListener(type, fn) {
    if (type === "gattserverdisconnected") {
      this._disconnectListeners.delete(fn);
    }
  }

  _consumeBridgeEvent(ev) {
    if (!ev || (ev.sessionId && ev.sessionId !== this._sessionId)) return;
    if (ev.event === "notify" && ev.hex) {
      const bytes = hexToUint8Array(ev.hex);
      if (bytes.byteLength === 0) return;
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      this._notifyValue = dv;
      for (const listener of [...this._notifyListeners]) {
        try {
          listener({ target: { value: dv } });
        } catch {
          // Ignore individual listener error.
        }
      }
    } else if (ev.event === "disconnected") {
      if (!this.gatt.connected && !this._sessionId) return;
      this._sessionId = "";
      this.gatt.connected = false;
      this._stopStreams();
      for (const listener of [...this._disconnectListeners]) {
        try {
          listener({ target: this });
        } catch {
          // Ignore individual listener error.
        }
      }
    }
  }

  _startStreams() {
    const sid = this._sessionId;
    if (!sid) return;
    if (typeof this._EventSourceCtor === "function") {
      try {
        const es = new this._EventSourceCtor(
          `${this._baseUrl}/api/bt/ble/events?sessionId=${encodeURIComponent(sid)}`
        );
        es.onmessage = msg => {
          if (this._sessionId !== sid) return;
          try {
            this._consumeBridgeEvent(JSON.parse(msg.data));
          } catch {
            // Ignore malformed SSE line.
          }
        };
        es.onerror = () => {
          if (this._eventSource === es) {
            try { es.close(); } catch { /* ignore */ }
            this._eventSource = null;
          }
          if (this._sessionId === sid && !this._pollTimer) {
            this._startPollLoop(sid);
          }
        };
        this._eventSource = es;
        return;
      } catch {
        this._eventSource = null;
      }
    }
    this._startPollLoop(sid);
  }

  _startPollLoop(sid) {
    if (this._pollTimer) clearInterval(this._pollTimer);
    this._pollTimer = setInterval(() => {
      if (this._sessionId !== sid || !this.gatt.connected || this._pollInFlight) return;
      this._pollInFlight = true;
      void this._fetchFn(`${this._baseUrl}/api/bt/ble/poll?sessionId=${encodeURIComponent(sid)}`, {
        cache: "no-store"
      })
        .then(r => (r?.ok ? r.json() : null))
        .then(data => {
          if (this._sessionId !== sid || !Array.isArray(data?.events)) return;
          for (const ev of data.events) {
            this._consumeBridgeEvent(ev);
          }
        })
        .catch(() => {})
        .finally(() => {
          this._pollInFlight = false;
        });
    }, 35);
    this._pollTimer.unref?.();
  }

  _stopStreams() {
    if (this._eventSource) {
      try { this._eventSource.close(); } catch { /* ignore */ }
      this._eventSource = null;
    }
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
    this._pollInFlight = false;
  }

  async _writeCharacteristic(slice, withoutResponse = true) {
    const sid = this._sessionId;
    if (!this.gatt.connected || !sid) {
      throw new Error("BLE GATT 会话已断开");
    }
    const hex = bytesToHexLower(slice);
    const res = await this._fetchFn(`${this._baseUrl}/api/bt/ble/write`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: sid, hex, withoutResponse: Boolean(withoutResponse) }),
      cache: "no-store"
    });
    const data = await res.json();
    if (Array.isArray(data?.events)) {
      for (const ev of data.events) {
        this._consumeBridgeEvent(ev);
      }
    }
    if (!res.ok || !data?.ok) {
      throw new Error(String(data?.error || "本机 BLE GATT 写入失败"));
    }
  }
}

export class BtBleOtaController extends EventTarget {
  constructor(options = {}) {
    const {
      bluetoothApi,
      hostBleBridge,
      hostBleBaseUrl = "",
      fetchFn,
      win,
      beforeBleSession,
      assertNoExternalConflict = null,
      handshakeTimeoutMs = BLE_HANDSHAKE_TIMEOUT_MS
    } = options;
    super();
    const hasExplicitBluetoothApi = Object.prototype.hasOwnProperty.call(options, "bluetoothApi");
    this.bluetoothApi = hasExplicitBluetoothApi
      ? bluetoothApi
      : (typeof navigator !== "undefined" ? navigator.bluetooth : null);
    this.fetchFn = fetchFn ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    this.win = win ?? (typeof window !== "undefined" ? window : null);
    this.hostBleBaseUrl = String(hostBleBaseUrl || "").replace(/\/+$/, "");
    this.hostBleMode = hostBleBridge === true
      ? "enabled"
      : (hostBleBridge === false || hasExplicitBluetoothApi ? "disabled" : "auto");
    this.hostBleSupported = hostBleBridge === true;
    this.hostBleProbed = hostBleBridge === true || this.hostBleMode === "disabled";
    this.activeConnectionUsesHostBridge = false;
    this.autoRelayConfirmAmbiguousLoader = null;
    this.autoVerifyConfirmAmbiguousReadback = null;
    this.beforeBleSession = beforeBleSession;
    this.assertNoExternalConflict = assertNoExternalConflict;
    this.handshakeTimeoutMs = handshakeTimeoutMs;
    this.customApprovedCatalog = new Map();
    this.confirmedReleaseCatalog = new Map();

    this.rcspMap = new Map();
    this.otaWrapper = new OTAWrapper({
      isUseAuth: () => false,
      isInnerReconnect: () => false,
      sanDevice: () => {},
      connectDevice: () => {},
      disconnectDevice: dev => {
        if (this.activeDeviceId && dev?.deviceId === this.activeDeviceId && !this.expectingLoaderDisconnect) {
          void this.disconnectGatt("sdk_disconnect");
        }
      },
      sendData: (dev, data) => {
        const token = this.connectionToken;
        void this.queueSend(dev?.deviceId, data, token).catch(err => {
          this.handleFatalWriteFailure(token, dev?.deviceId ?? "", err, { kind: "wrapper_send_error" });
        });
      },
      getRCSPImpl: dev => this.rcspMap.get(dev?.deviceId)
    });

    this.firmware = null;
    this.pendingReleaseManifest = null;
    this.importSeq = 0;
    this.importingCount = 0;
    this.selectingDevice = false;
    this.startingUpgrade = false;
    this.connectingBle = false;

    this.phase = "idle";
    this.activeDevice = null;
    this.activeDeviceId = "";
    this.gattServer = null;
    this.writeChar = null;
    this.notifyChar = null;
    this.writeMode = "";
    this.writeQueue = null;
    this.notifyHandler = null;
    this.disconnectHandler = null;
    this.connectionToken = 0;
    this.sdkCallbackToken = 0;
    this.activeHandshakeReject = null;

    this.authVerified = false;
    this.protocolReady = false;
    this.isMandatoryLoader = false;
    this.deviceInfo = null;
    this.updating = false;
    this.expectingLoaderDisconnect = false;
    this.pendingLoaderCallback = null;
    this.pendingReconnectInfo = null;
    this.targetBaseline = null;
    this.roundSeq = 0;
    this.activeRound = null;
    this.lastTransportStats = null;
    this.sessionTimer = null;
    this.evidenceEvents = [];
  }

  static sdkMetadata() {
    return {
      name: "Jieli-Tech/WeChat-Mini-Program-OTA",
      version: OTASdkVersion.VersionName,
      versionCode: OTASdkVersion.VersionCode,
      license: "Apache-2.0"
    };
  }

  isLocalLoopbackOrigin() {
    if (this.hostBleBaseUrl) return true;
    const loc = this.win?.location ?? (typeof location !== "undefined" ? location : null);
    const protocol = String(loc?.protocol ?? "");
    const hostname = String(loc?.hostname ?? "");
    if (protocol !== "http:" && protocol !== "https:") return false;
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]";
  }

  async probeHostBleBridge() {
    if (this.hostBleMode === "disabled") {
      this.hostBleSupported = false;
      this.hostBleProbed = true;
      return false;
    }
    if (this.hostBleMode === "enabled" && this.hostBleProbed && this.hostBleSupported) {
      return true;
    }
    if (typeof this.fetchFn !== "function" || (this.hostBleMode === "auto" && !this.isLocalLoopbackOrigin())) {
      this.hostBleSupported = false;
      this.hostBleProbed = true;
      return false;
    }
    try {
      const res = await this.fetchFn(`${this.hostBleBaseUrl}/api/bt/ble/status`, { cache: "no-store" });
      if (res?.ok) {
        const parsed = await res.json();
        this.hostBleSupported = Boolean(parsed?.supported);
      } else {
        this.hostBleSupported = false;
      }
    } catch {
      this.hostBleSupported = false;
    }
    this.hostBleProbed = true;
    return this.hostBleSupported;
  }

  isSupported() {
    if (this.hostBleSupported) return true;
    if (this.hostBleMode === "auto" && !this.hostBleProbed && this.isLocalLoopbackOrigin()) {
      return true;
    }
    return Boolean(this.bluetoothApi && typeof this.bluetoothApi.requestDevice === "function");
  }

  isImporting() {
    return this.importingCount > 0;
  }

  isSessionActive() {
    return Boolean(
      this.selectingDevice ||
      this.connectingBle ||
      this.startingUpgrade ||
      this.updating ||
      this.phase === "connecting" ||
      this.phase === "authenticating" ||
      this.phase === "upgrading" ||
      this.phase === "awaiting_loader_gesture" ||
      this.phase === "awaiting_post_reboot_verify"
    );
  }

  registerApprovedManifest(manifest, { trustedReleaseChannel = false, releaseChannelId = "" } = {}) {
    if (this.isSessionActive()) {
      throw new Error("蓝牙 BLE 会话进行中，禁止导入或变更发布清单");
    }
    if (!manifest || typeof manifest !== "object") {
      throw new Error("无效的固件发布清单对象");
    }
    if (trustedReleaseChannel && !String(releaseChannelId ?? "").trim()) {
      throw new Error("受控发布渠道必须提供非空渠道标识 (releaseChannelId)");
    }
    const entries = Array.isArray(manifest.packages) ? manifest.packages : [manifest];
    if (entries.length === 0) {
      throw new Error("固件发布清单不包含任何条目 (packages 为空)");
    }

    // Stage 1: Validate every entry completely into a local map BEFORE any mutation!
    const staged = new Map();
    const seenHashes = new Set();
    for (const item of entries) {
      if (!item || typeof item !== "object") {
        throw new Error("固件发布清单包含无效条目");
      }
      const sha = String(item?.sha256 ?? item?.approvedSha256 ?? "").trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(sha)) {
        throw new Error("固件发布清单必须包含 64 位十六进制 SHA-256");
      }
      if (seenHashes.has(sha)) {
        throw new Error(`固件发布清单中存在重复的 SHA-256 (${sha.slice(0, 12)}…)`);
      }
      seenHashes.add(sha);

      if (BLOCKED_HISTORICAL_UFW_CATALOG[sha]) {
        throw new Error(BLOCKED_HISTORICAL_UFW_CATALOG[sha]);
      }

      const product = String(item.product ?? "NTN-AC6323A").trim();
      if (product && product !== "NTN-AC6323A") {
        throw new Error(`固件发布清单适用产品 "${product}" 与当前蓝牙芯片目标 (NTN-AC6323A) 不匹配`);
      }
      const rawExpectedVer = String(item.expectedVersion ?? "").trim();
      const expectedVer = /^0x0+$/i.test(rawExpectedVer) ? "" : rawExpectedVer;
      const expectedCode = Number(item.expectedVersionCode) > 0
        ? Number(item.expectedVersionCode)
        : null;
      if (!expectedVer && expectedCode === null) {
        throw new Error(`固件发布清单条目 (${sha.slice(0, 12)}…) 缺少有效的目标版本号`);
      }

      const builtin = APPROVED_UFW_CATALOG[sha] ?? null;
      if (builtin && !trustedReleaseChannel) {
        if (
          (product && product !== builtin.product) ||
          (expectedVer && expectedVer !== builtin.expectedVersion) ||
          (expectedCode !== null && expectedCode !== builtin.expectedVersionCode)
        ) {
          throw new Error(
            `普通导入清单不得覆盖内置批准基准 (${sha.slice(0, 12)}…，内置预期 v${builtin.expectedVersion})`
          );
        }
        // Identical declaration to built-in catalog: skip mutating customApprovedCatalog so builtin source stays authoritative.
        continue;
      }

      const channelTag = trustedReleaseChannel ? `confirmed_release_channel:${String(releaseChannelId).trim()}` : "user_imported_manifest";
      staged.set(sha, {
        approved: Boolean(trustedReleaseChannel),
        metadataBound: true,
        metadataSource: channelTag,
        product: product || "NTN-AC6323A",
        expectedVersion: expectedVer,
        expectedVersionCode: expectedCode,
        compatibility: String(item.compatibility ?? "manifest_declared"),
        label: String(item.label ?? `${trustedReleaseChannel ? "受控渠道" : "本地清单声明"} v${expectedVer || formatRscpVersionCode(expectedCode)}`)
      });
    }

    // Stage 2: Atomic commit after 100% validation passed.
    const targetMap = trustedReleaseChannel ? this.confirmedReleaseCatalog : this.customApprovedCatalog;
    for (const [sha, entry] of staged.entries()) {
      targetMap.set(sha, entry);
    }

    this.recordEvidence("release_manifest_registered", {
      entries: entries.length,
      committed: staged.size,
      trustedReleaseChannel: Boolean(trustedReleaseChannel),
      releaseChannelId: trustedReleaseChannel ? String(releaseChannelId).trim() : ""
    });

    if (this.firmware && staged.has(this.firmware.sha256)) {
      const refreshed = resolveFirmwareReleaseMetadata(
        this.firmware.sha256,
        null,
        this.customApprovedCatalog,
        this.confirmedReleaseCatalog
      );
      const changed =
        refreshed.expectedVersion !== this.firmware.expectedVersion ||
        refreshed.expectedVersionCode !== this.firmware.expectedVersionCode ||
        refreshed.metadataSource !== this.firmware.metadataSource ||
        refreshed.approved !== this.firmware.approved;
      if (changed) {
        this.firmware = { ...this.firmware, ...refreshed };
        this.invalidatePreviousRoundOnSelectionChange("manifest_updated");
        this.setPhase(
          this.protocolReady ? (this.isMandatoryLoader ? "loader_ready" : "ready") : "file_loaded",
          this.describeLoadedFirmware(this.firmware)
        );
      }
    }
    return entries.length;
  }

  describeLoadedFirmware(fw) {
    if (!fw) return "尚未载入 .ufw 固件文件";
    if (fw.metadataBound) {
      const verTag = fw.expectedVersion || formatRscpVersionCode(fw.expectedVersionCode) || `0x${Number(fw.expectedVersionCode).toString(16)}`;
      if (fw.approved) {
        return `已载入批准固件 ${fw.name}（目标版本 v${verTag} · 产品 ${fw.product} · 来源 ${fw.metadataSource}）`;
      }
      return `已载入声明固件 ${fw.name}（本地清单预期 v${verTag} · 非内置批准来源）`;
    }
    return `文件已载入：${fw.name}（${fw.size} B · 未绑定发布清单目标版本）`;
  }

  emit(name, detail) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  recordEvidence(step, detail = {}) {
    const item = {
      time: new Date().toISOString(),
      roundId: this.activeRound?.roundId ?? null,
      step,
      ...detail
    };
    this.evidenceEvents.push(item);
    if (this.evidenceEvents.length > 500) {
      this.evidenceEvents.splice(0, this.evidenceEvents.length - 500);
    }
    this.emit("evidence", item);
  }

  publicFirmwareSummary(fw = this.firmware) {
    if (!fw) return null;
    return {
      name: fw.name,
      size: fw.size,
      sha256: fw.sha256,
      approved: Boolean(fw.approved),
      metadataBound: Boolean(fw.metadataBound),
      metadataSource: fw.metadataSource || "none",
      product: fw.product || "",
      expectedVersion: fw.expectedVersion || "",
      expectedVersionCode: fw.expectedVersionCode ?? null,
      compatibility: fw.compatibility || ""
    };
  }

  setPhase(phase, message, extra = {}) {
    this.phase = phase;
    this.emit("state", {
      phase,
      message,
      ready: this.protocolReady,
      authVerified: this.authVerified,
      isMandatoryLoader: this.isMandatoryLoader,
      updating: this.updating,
      sessionActive: this.isSessionActive(),
      roundId: this.activeRound?.roundId ?? null,
      verdict: this.activeRound?.verdict ?? null,
      deviceInfo: this.deviceInfo,
      firmware: this.publicFirmwareSummary(),
      targetBaseline: this.targetBaseline,
      ...extra
    });
  }

  invalidatePreviousRoundOnSelectionChange(reason) {
    if (this.activeRound && !this.updating && this.phase !== "awaiting_loader_gesture") {
      this.recordEvidence("previous_round_closed", {
        previousRoundId: this.activeRound.roundId,
        previousVerdict: this.activeRound.verdict,
        reason
      });
      this.activeRound = null;
      this.targetBaseline = null;
    }
  }

  accumulateChannelTransportStats(queue = this.writeQueue) {
    if (!queue) return;
    const snap = queue.snapshotStats();
    this.lastTransportStats = snap;
    if (this.activeRound) {
      const acc = this.activeRound.transportStats;
      if (!queue._countedInRound) {
        queue._countedInRound = { packetsSent: 0, bytesSent: 0, retries: 0, fallback20BTriggers: 0, writeTimeouts: 0, writeErrors: 0 };
      }
      const prev = queue._countedInRound;
      acc.packetsSent += Math.max(0, snap.packetsSent - prev.packetsSent);
      acc.bytesSent += Math.max(0, snap.bytesSent - prev.bytesSent);
      acc.retries += Math.max(0, snap.retries - prev.retries);
      acc.fallback20BTriggers += Math.max(0, snap.fallback20BTriggers - prev.fallback20BTriggers);
      acc.writeTimeouts += Math.max(0, snap.writeTimeouts - prev.writeTimeouts);
      acc.writeErrors += Math.max(0, snap.writeErrors - prev.writeErrors);
      acc.peakInFlightCount = Math.max(acc.peakInFlightCount, snap.peakInFlightCount);
      Object.assign(prev, {
        packetsSent: snap.packetsSent,
        bytesSent: snap.bytesSent,
        retries: snap.retries,
        fallback20BTriggers: snap.fallback20BTriggers,
        writeTimeouts: snap.writeTimeouts,
        writeErrors: snap.writeErrors
      });
    }
  }

  async importFirmwareFile(fileName, arrayBufferOrLoader, releaseManifest = null) {
    if (this.updating || this.startingUpgrade || this.phase === "awaiting_loader_gesture") {
      throw new Error("蓝牙固件升级会话进行中，禁止更换固件包");
    }
    const myImportSeq = ++this.importSeq;
    this.importingCount += 1;
    try {
      const rawBuffer = typeof arrayBufferOrLoader === "function"
        ? await arrayBufferOrLoader()
        : await arrayBufferOrLoader;

      if (myImportSeq !== this.importSeq || this.updating || this.startingUpgrade || this.phase === "awaiting_loader_gesture") {
        this.recordEvidence("stale_firmware_import_ignored", { fileName, importSeq: myImportSeq });
        return this.publicFirmwareSummary();
      }

      const validated = await validateUfwFirmware(
        fileName,
        rawBuffer,
        releaseManifest,
        this.customApprovedCatalog,
        this.confirmedReleaseCatalog
      );

      if (myImportSeq !== this.importSeq || this.updating || this.startingUpgrade || this.phase === "awaiting_loader_gesture") {
        this.recordEvidence("stale_firmware_import_ignored", { fileName, importSeq: myImportSeq });
        return this.publicFirmwareSummary();
      }

      this.invalidatePreviousRoundOnSelectionChange("reselect_firmware");
      this.firmware = validated;
      const summary = this.publicFirmwareSummary(validated);
      this.recordEvidence("firmware_imported", summary);
      this.setPhase(
        this.protocolReady ? (this.isMandatoryLoader ? "loader_ready" : "ready") : "file_loaded",
        this.describeLoadedFirmware(validated)
      );
      return summary;
    } finally {
      this.importingCount = Math.max(0, this.importingCount - 1);
    }
  }

  async scanNearbyBleDevices({
    fetchFn = this.fetchFn ?? (typeof fetch === "function" ? fetch : null),
    durationMs = 3200,
    win = this.win ?? (typeof window !== "undefined" ? window : null)
  } = {}) {
    let hostScan = { supported: false, platform: "", error: "", durationMs: 0, devices: [] };
    const loc = win?.location ?? (typeof location !== "undefined" ? location : null);
    const protocol = String(loc?.protocol ?? "");
    const hostname = String(loc?.hostname ?? "");
    const isLoopback =
      Boolean(this.hostBleBaseUrl) ||
      hostname === "127.0.0.1" ||
      hostname === "localhost" ||
      hostname === "::1" ||
      hostname === "[::1]";
    const isStaticRemoteHttps = protocol === "https:" && Boolean(hostname) && !isLoopback;
    if (typeof fetchFn === "function" && !isStaticRemoteHttps) {
      try {
        const ms = Math.max(800, Math.min(4800, Number(durationMs) || 3200));
        const res = await fetchFn(`${this.hostBleBaseUrl}/api/bt/scan?ms=${ms}`, { cache: "no-store" });
        if (res?.ok) {
          const parsed = await res.json();
          if (parsed && typeof parsed === "object") {
            hostScan = {
              supported: Boolean(parsed.supported),
              platform: String(parsed.platform ?? ""),
              error: String(parsed.error ?? ""),
              durationMs: Number(parsed.durationMs) || 0,
              devices: Array.isArray(parsed.devices) ? parsed.devices : []
            };
          }
        } else if (res && (res.status === 404 || res.status === 405 || res.status === 501)) {
          hostScan.supported = false;
          hostScan.error = "host_scan_not_deployed";
        }
      } catch (err) {
        hostScan.error = String(err?.message ?? err ?? "scan_fetch_failed");
      }
    } else if (isStaticRemoteHttps) {
      hostScan.error = "static_https_skip";
    }

    let authorizedDevices = [];
    if (typeof this.bluetoothApi?.getDevices === "function") {
      try {
        const list = await this.bluetoothApi.getDevices();
        authorizedDevices = Array.isArray(list) ? list : [];
      } catch {
        authorizedDevices = [];
      }
    }

    const candidates = hostScan.devices.map((dev, idx) => {
      const bleAdvName = dev.bleName !== undefined
        ? String(dev.bleName ?? "").trim()
        : (dev.hasBleAdv === false ? "" : String(dev.name ?? "").trim());
      return {
        candidateKey: normalizeMac(dev.mac) || `host:${String(dev.name || "").trim()}:${idx}`,
        name: String(dev.name || dev.classicName || "未广播名称").trim(),
        advertisedName: bleAdvName,
        classicName: String(dev.classicName || "").trim(),
        mac: normalizeMac(dev.mac),
        addressType: String(dev.addressType || ""),
        rssi: Number.isFinite(Number(dev.rssi)) ? Number(dev.rssi) : null,
        hasBleAdv: Boolean(dev.hasBleAdv),
        hasClassic: Boolean(dev.hasClassic),
        paired: Boolean(dev.paired),
        uuids: Array.isArray(dev.uuids) ? dev.uuids : [],
        manufacturerIds: Array.isArray(dev.manufacturerIds) ? dev.manufacturerIds : [],
        source: "host_ble_scan",
        browserAuthorized: false,
        bleDevice: null
      };
    });

    if (this.activeDevice && this.protocolReady && this.authVerified && this.gattServer?.connected &&
        !authorizedDevices.some(dev => dev?.id === this.activeDeviceId)) {
      authorizedDevices = [...authorizedDevices, this.activeDevice];
    }

    const isNtnBrowserDev = dev => {
      const n = String(dev?.name ?? "").trim();
      return /^(NTN|JL)/i.test(n);
    };

    for (const candidate of candidates) {
      const info = this.getAuthenticatedCandidate(candidate.mac);
      if (info) {
        candidate.browserAuthorized = true;
        candidate.bleDevice = this.activeDevice;
        candidate.authenticatedName = info.deviceName;
      }
    }

    for (const authDev of authorizedDevices) {
      if (!authDev) continue;
      const info = this.protocolReady && this.authVerified && this.gattServer?.connected &&
        this.activeDeviceId === authDev.id ? this.deviceInfo : null;
      if (!info && !isNtnBrowserDev(authDev)) continue;
      const authName = String(authDev.name || "").trim();
      // An authorized device ID cannot be joined to a WinRT address by name.
      if (!candidates.some(c => c.bleDevice?.id === authDev.id ||
          (!info && c.source === "host_ble_scan" && (c.name === authName || c.classicName === authName)))) {
        candidates.push({
          candidateKey: `auth:${String(authDev.id || authName)}`,
          name: authName || "Authorized-BLE",
          classicName: "",
          mac: info?.bleAddr || info?.edrAddr || "",
          authenticatedName: info?.deviceName || "",
          addressType: "",
          rssi: null,
          hasBleAdv: false,
          hasClassic: false,
          paired: false,
          uuids: [],
          manufacturerIds: [],
          source: "browser_authorized",
          browserAuthorized: true,
          bleDevice: authDev
        });
      }
    }

    this.recordEvidence("ble_nearby_scan", {
      hostSupported: hostScan.supported,
      hostError: hostScan.error,
      durationMs: hostScan.durationMs,
      discoveredCount: candidates.length,
      devices: candidates.map(c => ({
        name: c.name,
        classicName: c.classicName,
        mac: c.mac,
        rssi: c.rssi,
        browserAuthorized: c.browserAuthorized,
        source: c.source
      }))
    });

    return {
      hostSupported: hostScan.supported,
      hostError: hostScan.error,
      durationMs: hostScan.durationMs,
      devices: candidates
    };
  }

  getAuthenticatedCandidate(mac) {
    const address = normalizeMac(mac);
    const info = this.deviceInfo;
    if (!address || !info || !this.protocolReady || !this.authVerified || !this.gattServer?.connected) return null;
    return [info.edrAddr, info.bleAddr].includes(address) ? info : null;
  }

  async _resolveHostBridgeDevices({
    candidate = null,
    targetMac = "",
    forLoaderRelay = false,
    forPostRebootVerify = false
  } = {}) {
    const pushUniqueMac = (arr, rawMac, rawName = "") => {
      const m = normalizeMac(rawMac);
      if (!m || arr.some(item => item.mac === m)) return;
      arr.push({ mac: m, name: String(rawName || "").trim(), expectedMac: "" });
    };

    const explicitMac = normalizeMac(targetMac || candidate?.mac);
    if (explicitMac && !forLoaderRelay && !forPostRebootVerify) {
      return [{
        mac: explicitMac,
        name: String(candidate?.name || candidate?.classicName || "").trim(),
        expectedMac: explicitMac
      }];
    }

    if (forLoaderRelay) {
      const list = [];
      const base = this.activeRound?.baseline ?? this.targetBaseline;
      pushUniqueMac(list, this.pendingReconnectInfo?.deviceBleMac, "JL-OTA-Loader");
      pushUniqueMac(list, deriveAc6323aLoaderBleMac(base?.bleAddr || base?.edrAddr), "JL-OTA-Loader");
      pushUniqueMac(list, base?.bleAddr, base?.initialDeviceName);
      pushUniqueMac(list, base?.edrAddr, base?.initialDeviceName);
      pushUniqueMac(list, explicitMac, candidate?.name);
      const scan = await this.scanNearbyBleDevices({ durationMs: 2200 });
      for (const dev of scan.devices) {
        if (dev.hasBleAdv && dev.mac) {
          pushUniqueMac(list, dev.mac, dev.name);
        }
      }
      if (list.length === 0) {
        throw new Error("未发现升级引导器 (Loader) BLE 广播，请确认终端保持供电后重试。");
      }
      return list;
    }

    if (forPostRebootVerify) {
      const list = [];
      const base = this.activeRound?.baseline ?? this.targetBaseline;
      pushUniqueMac(list, base?.bleAddr, base?.initialDeviceName);
      pushUniqueMac(list, base?.edrAddr, base?.initialDeviceName);
      pushUniqueMac(list, explicitMac, candidate?.name);
      if (list.length === 0) {
        const scan = await this.scanNearbyBleDevices({ durationMs: 2800 });
        const live = scan.devices.filter(d => d.mac && d.hasBleAdv);
        if (live.length === 1) {
          pushUniqueMac(list, live[0].mac, live[0].name);
        }
      }
      if (list.length === 0) {
        throw new Error("尚未发现在线重启后的目标蓝牙广播，请等待 2–3 秒后重试。");
      }
      return list;
    }

    const scan = await this.scanNearbyBleDevices({ durationMs: 3000 });
    const withMac = scan.devices.filter(d => d.mac);
    if (withMac.length === 1) {
      return [{
        mac: withMac[0].mac,
        name: withMac[0].name,
        expectedMac: withMac[0].mac
      }];
    }
    if (withMac.length > 1) {
      throw new Error(`检测到附近有 ${withMac.length} 台 NTN 蓝牙设备，请在扫描列表中勾选目标设备后再连接。`);
    }
    throw new Error("本次未扫描到附近的 NTN 蓝牙广播，请确认终端已上电且蓝牙未被其他设备占用。");
  }

  async selectAndConnect({
    forLoaderRelay = false,
    forPostRebootVerify = false,
    candidate = null,
    targetMac = "",
    confirmAmbiguousLoader,
    confirmAmbiguousReadback
  } = {}) {
    if (!this.hostBleProbed && this.hostBleMode !== "disabled") {
      await this.probeHostBleBridge();
    }
    if (!this.isSupported()) {
      throw new Error("当前浏览器不支持 Web Bluetooth，请使用桌面版 Chrome 或 Edge 并通过本地安全地址访问。");
    }
    if (this.startingUpgrade) {
      throw new Error("蓝牙升级启动处理中，请稍候");
    }
    if (this.selectingDevice || this.connectingBle) {
      throw new Error("正在选择或连接蓝牙设备，请稍候");
    }
    if ((this.updating || this.phase === "awaiting_loader_gesture") && !forLoaderRelay) {
      throw new Error("蓝牙升级会话进行中");
    }
    this.assertNoExternalConflict?.("蓝牙 BLE 操作");

    const checkMac = normalizeMac(targetMac || candidate?.mac);
    if (!forLoaderRelay && !forPostRebootVerify) {
      const info = this.getAuthenticatedCandidate(checkMac);
      if (info) {
        this.recordEvidence("ble_candidate_current_connection_confirmed", {
          deviceName: info.deviceName,
          mac: checkMac,
          versionName: info.versionName
        });
        return info;
      }
    }

    this.selectingDevice = true;
    let bleDevice;
    try {
      if (!forLoaderRelay && typeof this.beforeBleSession === "function") {
        await this.beforeBleSession();
      }
      this.assertNoExternalConflict?.("蓝牙 BLE 设备选择");

      if (candidate?.bleDevice?.gatt) {
        bleDevice = candidate.bleDevice;
      } else if (this.hostBleSupported) {
        const targets = await this._resolveHostBridgeDevices({
          candidate,
          targetMac,
          forLoaderRelay,
          forPostRebootVerify
        });
        let lastHostErr = null;
        for (const item of targets) {
          const hostDev = new HostWinRtBleDevice({
            mac: item.mac,
            name: item.name,
            baseUrl: this.hostBleBaseUrl,
            fetchFn: this.fetchFn
          });
          try {
            this.assertNoExternalConflict?.("蓝牙 BLE 连接");
            return await this.connectBleDevice(hostDev, {
              expectedCandidateMac: item.expectedMac,
              forLoaderRelay,
              forPostRebootVerify,
              confirmAmbiguousLoader,
              confirmAmbiguousReadback
            });
          } catch (hostErr) {
            lastHostErr = hostErr;
            if (targets.length === 1) throw hostErr;
          }
        }
        throw lastHostErr ?? new Error("本机 BLE 直连未找到可用目标设备");
      } else {
        const filters = candidate ? buildBleRequestFiltersForCandidate(candidate) : buildBleRequestFilters();
        const chooserStartedAt = Date.now();
        try {
          bleDevice = await this.bluetoothApi.requestDevice(filters);
        } catch (chooserErr) {
          const rawMsg = String(chooserErr?.message ?? chooserErr ?? "");
          if (/User cancelled the requestDevice\(\) chooser/i.test(rawMsg)) {
            if (Date.now() - chooserStartedAt < 200) {
              throw new Error(
                "当前内嵌浏览器不支持弹出 Web Bluetooth 选择窗口（已自动取消 requestDevice）。请用独立桌面 Chrome / Edge 打开 http://127.0.0.1:8765，或使用本机 Windows 服务直连。"
              );
            }
            throw new Error("已取消蓝牙设备选择（未连接 BLE 芯片）。");
          }
          throw chooserErr;
        }
      }
      this.assertNoExternalConflict?.("蓝牙 BLE 连接");
      return await this.connectBleDevice(bleDevice, {
        expectedCandidateMac: normalizeMac(targetMac || candidate?.mac),
        forLoaderRelay,
        forPostRebootVerify,
        confirmAmbiguousLoader,
        confirmAmbiguousReadback
      });
    } catch (err) {
      if (forPostRebootVerify && this.activeRound?.sdkCompleted && this.phase === "awaiting_post_reboot_verify") {
        const msg = String(err?.message ?? err);
        this.setPhase(
          "awaiting_post_reboot_verify",
          `尚未完成重启回读（${msg}）。请等待蓝牙芯片重启完成并广播后，再次点击【升级后重连核验新版本】。`,
          { progress: 100 }
        );
      }
      throw err;
    } finally {
      this.selectingDevice = false;
    }
  }

  async connectBleDevice(bleDevice, {
    expectedCandidateMac = "",
    forLoaderRelay = false,
    forPostRebootVerify = false,
    confirmAmbiguousLoader,
    confirmAmbiguousReadback
  } = {}) {
    if (!bleDevice?.gatt) {
      throw new Error("未选择有效的 BLE 设备");
    }
    this.assertNoExternalConflict?.("蓝牙 BLE 连接");
    if (!forLoaderRelay && !forPostRebootVerify) {
      this.invalidatePreviousRoundOnSelectionChange("reconnect_device");
    }

    const preserveRound = forLoaderRelay || forPostRebootVerify;
    await this.disconnectGatt("switch_device", {
      keepUpgradeSession: forLoaderRelay,
      preserveRound
    });

    const token = ++this.connectionToken;
    const deviceId = String(bleDevice.id || `ble-${token}`);
    const deviceName = String(bleDevice.name || "Unnamed-BLE");
    this.activeConnectionUsesHostBridge = Boolean(bleDevice.isHostBridge);
    this.connectingBle = true;
    this.activeDevice = bleDevice;
    this.activeDeviceId = deviceId;
    this.authVerified = false;
    this.protocolReady = false;
    this.isMandatoryLoader = false;
    this.deviceInfo = null;
    this.writeQueue = new BleSerialWriteQueue({
      onFatalFailure: (err, meta) => {
        this.handleFatalWriteFailure(token, deviceId, err, meta);
      }
    });

    this.recordEvidence("ble_connecting", {
      deviceName,
      forLoaderRelay,
      forPostRebootVerify
    });
    this.setPhase("connecting", `正在连接 BLE 设备 ${deviceName}…`);

    let handshakeTimer = null;
    try {
      const handshakeAbort = new Promise((_, reject) => {
        this.activeHandshakeReject = reject;
        handshakeTimer = setTimeout(() => {
          reject(new Error(`BLE RCSP 握手与设备认证超时 (${this.handshakeTimeoutMs} ms)`));
        }, this.handshakeTimeoutMs);
      });
      handshakeAbort.catch(() => {});

      const info = await Promise.race([
        this.performGattAuthAndInit(bleDevice, deviceId, deviceName, token),
        handshakeAbort
      ]);
      clearTimeout(handshakeTimer);
      handshakeTimer = null;
      this.activeHandshakeReject = null;
      this.connectingBle = false;

      if (token !== this.connectionToken) {
        throw new Error("BLE 连接已被新请求取消");
      }
      if (
        expectedCandidateMac &&
        ![
          normalizeMac(info.edrAddr),
          normalizeMac(info.bleAddr),
          ...(info.isMandatoryUpgrade ? [reverseMacBytes(info.edrAddr)] : [])
        ].includes(expectedCandidateMac)
      ) {
        throw new Error(`设备回读地址无法核对所选条目（扫描地址 ${expectedCandidateMac}），请重新选择目标。`);
      }

      this.protocolReady = true;
      this.isMandatoryLoader = info.isMandatoryUpgrade;
      this.deviceInfo = info;
      this.otaWrapper.onRcspInitSuccess(new JlOtaDevice(deviceId));

      if (forLoaderRelay) {
        await this.verifyAndResumeLoaderRelay(deviceId, deviceName, info, confirmAmbiguousLoader);
        return info;
      }

      if (forPostRebootVerify) {
        let readbackIsolationConfirmed = false;
        const round = this.activeRound;
        const corrPreview = round
          ? evaluateTargetCorrelation({ baseline: round.baseline, candidate: info, mode: "post_reboot" })
          : null;
        const noBaselineAddr = Boolean(round && !round.baseline.edrAddr && !round.baseline.bleAddr);
        const versionLooksValidForReadback = Boolean(
          round?.sdkCompleted &&
          !info.isMandatoryUpgrade &&
          info.versionKnown
        );
        if (
          versionLooksValidForReadback &&
          corrPreview?.status === "ambiguous" &&
          noBaselineAddr &&
          typeof confirmAmbiguousReadback === "function"
        ) {
          readbackIsolationConfirmed = Boolean(await confirmAmbiguousReadback({
            deviceName,
            versionDisplay: info.displayVersion,
            readbackEdr: info.edrAddr,
            readbackBle: info.bleAddr,
            rawReadbackEdr: info.rawEdrAddr,
            rawReadbackBle: info.rawBleAddr,
            firmwareName: round.lockedFirmware.name,
            firmwareSha256: round.lockedFirmware.sha256
          }));
          if (!readbackIsolationConfirmed) {
            round.verdict = "failed_readback_isolation_declined";
            round.verification = null;
            this.recordEvidence("post_reboot_verify_failed", {
              reason: "readback_isolation_declined",
              deviceName,
              readbackEdr: info.edrAddr,
              readbackBle: info.bleAddr
            });
            this.setPhase(
              "verify_target_unknown",
              "重连回读核验已中止：操作员未确认从写入到本次回读选择器全程维持单板物理隔离。"
            );
            throw new Error("未确认回读期间单目标物理隔离，目标身份无法确认");
          }
        }
        this.verifyPostRebootReadback(deviceName, info, { readbackIsolationConfirmed });
        return info;
      }

      if (info.isMandatoryUpgrade) {
        this.setPhase("loader_ready", `已连接单备份恢复引导器 (${deviceName})，选择配套 .ufw 后执行目标核验恢复升级`);
      } else {
        this.setPhase("ready", `蓝牙芯片已认证就绪 · 当前固件版本：${info.displayVersion}`);
      }
      return info;
    } catch (error) {
      if (handshakeTimer) clearTimeout(handshakeTimer);
      this.activeHandshakeReject = null;
      this.connectingBle = false;
      const alreadySetVerifyPhase = forPostRebootVerify && (
        this.phase.startsWith("verify_") ||
        this.phase === "pending_manual_target_verification"
      );
      await this.disconnectGatt("handshake_failed", {
        keepUpgradeSession: forLoaderRelay,
        preserveRound
      });
      const msg = String(error?.message ?? error);
      this.recordEvidence("ble_connect_failed", {
        deviceName,
        forLoaderRelay,
        forPostRebootVerify,
        phase: this.phase,
        error: msg
      });
      if (forLoaderRelay && (this.updating || this.activeRound)) {
        this.setPhase("awaiting_loader_gesture", `连接引导器未通过：${msg}。请核对设备隔离状态后重新点击阶段 2 按钮。`);
      } else if (forPostRebootVerify && this.activeRound?.sdkCompleted && !alreadySetVerifyPhase) {
        this.setPhase(
          "awaiting_post_reboot_verify",
          `固件已写入完成 (100%)，本次重连回读失败：${msg}。请等待 2–3 秒确认芯片重启完成（必要时重新上下电）后再次点击【升级后重连核验新版本】。`,
          { progress: 100 }
        );
      } else if (!alreadySetVerifyPhase) {
        this.setPhase("error", msg);
      }
      throw error;
    }
  }

  async performGattAuthAndInit(bleDevice, deviceId, deviceName, token) {
    this.disconnectHandler = () => {
      if (token !== this.connectionToken) return;
      this.handleUnexpectedBleDisconnect(deviceId, deviceName);
    };
    bleDevice.addEventListener?.("gattserverdisconnected", this.disconnectHandler);

    const server = await bleDevice.gatt.connect();
    if (token !== this.connectionToken) throw new Error("连接已取消");
    this.gattServer = server;

    const service = await server.getPrimaryService(BLE_RCSP_SERVICE);
    const writeChar = await service.getCharacteristic(BLE_RCSP_WRITE);
    const notifyChar = await service.getCharacteristic(BLE_RCSP_NOTIFY);

    const props = writeChar.properties ?? {};
    const canWriteNoResp = Boolean(props.writeWithoutResponse && typeof writeChar.writeValueWithoutResponse === "function");
    const canWriteWithResp = Boolean(props.write && (typeof writeChar.writeValueWithResponse === "function" || typeof writeChar.writeValue === "function"));
    if ((!canWriteNoResp && !canWriteWithResp) || !notifyChar.properties?.notify) {
      throw new Error("目标设备不支持杰理 AE00/AE01/AE02 RCSP 升级特征");
    }

    this.writeChar = writeChar;
    this.notifyChar = notifyChar;
    this.writeMode = canWriteNoResp ? "writeWithoutResponse" : "writeWithResponse";

    this.recordEvidence("gatt_discovered", {
      deviceName,
      service: BLE_RCSP_SERVICE,
      writeMode: this.writeMode,
      properties: {
        write: Boolean(props.write),
        writeWithoutResponse: Boolean(props.writeWithoutResponse),
        notify: Boolean(notifyChar.properties?.notify)
      }
    });

    let activeAuth = null;
    let activeRcsp = null;

    this.notifyHandler = event => {
      if (token !== this.connectionToken) return;
      const dv = event?.target?.value ?? notifyChar.value;
      if (!dv) return;
      const bytes = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice();
      if (!this.authVerified && activeAuth) {
        activeAuth.handlerAuth(deviceId, bytes);
      } else if (activeRcsp) {
        activeRcsp.transmitDeviceData(new BtDevice(deviceId, deviceName), bytes);
      }
    };
    notifyChar.addEventListener("characteristicvaluechanged", this.notifyHandler);
    await notifyChar.startNotifications();

    this.setPhase("authenticating", `正在对 ${deviceName} 执行 RCSP 设备双向认证…`);

    await new Promise((resolve, reject) => {
      activeAuth = new Auth();
      activeAuth.startAuth(
        deviceId,
        {
          onSendData: (_devId, arrayBuf) => {
            if (token !== this.connectionToken) return;
            void this.queueSend(deviceId, new Uint8Array(arrayBuf), token).catch(err => {
              if (token === this.connectionToken) reject(err);
            });
          },
          onAuthSuccess: () => {
            activeAuth = null;
            if (token === this.connectionToken) resolve();
          },
          onAuthFailed: () => {
            activeAuth = null;
            if (token === this.connectionToken) {
              reject(new Error("蓝牙芯片 RCSP 设备认证未通过（密钥不匹配或非本产品蓝牙固件）"));
            }
          }
        },
        true
      );
    });

    if (token !== this.connectionToken) throw new Error("连接已取消");
    this.authVerified = true;
    this.recordEvidence("rcsp_auth_ok", { deviceName });

    const rawInfo = await new Promise((resolve, reject) => {
      const rcsp = new RcspImpl();
      activeRcsp = rcsp;
      this.rcspMap.set(deviceId, rcsp);
      let initSettled = false;
      rcsp.setOnSendDataCallback({
        sendDataToDevice: (_btDev, bytes) => {
          if (token !== this.connectionToken || !this.writeQueue || this.writeQueue.closed || this.writeQueue.frozen) {
            return false;
          }
          void this.queueSend(deviceId, bytes, token).catch(err => {
            if (token !== this.connectionToken) return;
            if (!initSettled) {
              initSettled = true;
              reject(err);
            }
            this.handleFatalWriteFailure(token, deviceId, err, { kind: "rcsp_send_error" });
          });
          return Boolean(this.writeQueue && !this.writeQueue.closed && !this.writeQueue.frozen);
        }
      });

      const cb = new OnRcspCallback();
      cb.onRcspInit = (btDev, isInit) => {
        if (token !== this.connectionToken || initSettled) return;
        initSettled = true;
        if (!isInit || !btDev) {
          reject(new Error("RCSP TargetInfo 协议初始化失败"));
          return;
        }
        const devInfo = rcsp.getDeviceInfo(btDev);
        if (!devInfo) {
          reject(new Error("未能读取到蓝牙芯片 TargetInfo 设备信息"));
          return;
        }
        resolve(devInfo);
      };
      rcsp.addOnRcspCallback(cb);
      rcsp.transmitDeviceState(new BtDevice(deviceId, deviceName), ConnectState.CONNECTED);
    });

    if (token !== this.connectionToken) throw new Error("连接已取消");

    const isMandatoryUpgrade = rawInfo.mandatoryUpgradeFlag === CmdGetTargetInfo.FLAG_MANDATORY_UPGRADE;
    const negotiatedSendMtu = Number(rawInfo.sendMtu) || 0;
    if (negotiatedSendMtu > 23 && this.writeQueue) {
      this.writeQueue.setChunkLimit(Math.min(244, negotiatedSendMtu - 3));
    }

    const normVer = normalizeTargetVersion(rawInfo.versionName, rawInfo.versionCode, isMandatoryUpgrade);
    const summary = {
      deviceId,
      deviceName,
      versionName: normVer.versionName,
      rawVersionName: normVer.rawVersionName,
      versionCode: normVer.versionCode,
      versionKnown: normVer.versionKnown,
      displayVersion: normVer.displayVersion,
      ubootVersionName: String(rawInfo.ubootVersionName || "").trim(),
      edrAddr: normalizeMac(rawInfo.edrAddr),
      bleAddr: normalizeMac(rawInfo.bleAddr),
      rawEdrAddr: String(rawInfo.edrAddr ?? "").trim(),
      rawBleAddr: String(rawInfo.bleAddr ?? "").trim(),
      vid: Number(rawInfo.vid) || 0,
      pid: Number(rawInfo.pid) || 0,
      uid: Number(rawInfo.uid) || 0,
      sendMtu: negotiatedSendMtu,
      receiveMtu: Number(rawInfo.receiveMtu) || 0,
      gattChunkBytes: this.writeQueue?.chunkLimit ?? 20,
      isSupportDoubleBackup: Boolean(rawInfo.isSupportDoubleBackup),
      isNeedBootLoader: Boolean(rawInfo.isNeedBootLoader),
      isMandatoryUpgrade
    };

    this.recordEvidence(isMandatoryUpgrade ? "mandatory_loader_ready" : "normal_target_info_ready", summary);
    return summary;
  }

  handleFatalWriteFailure(token, deviceId, error, meta = {}) {
    if (token !== this.connectionToken) {
      // Stale write callback from an older connection session: mask completely.
      return;
    }
    this.accumulateChannelTransportStats();
    const msg = String(error?.message ?? error ?? "BLE GATT 特征写入失败");
    this.recordEvidence("gatt_write_fatal", {
      deviceId,
      token,
      kind: meta.kind || "write_error",
      error: msg,
      stats: this.lastTransportStats
    });

    if (this.activeHandshakeReject) {
      const reject = this.activeHandshakeReject;
      this.activeHandshakeReject = null;
      reject(error instanceof Error ? error : new Error(msg));
      return;
    }

    if (this.updating) {
      if (deviceId) {
        try { this.otaWrapper.cancelOTA(new JlOtaDevice(deviceId)); } catch { /* ignore */ }
      }
      this.failUpgrade(OtaError.ERR_OTA_FAIL, msg);
      return;
    }

    void this.disconnectGatt("gatt_write_fatal", { keepUpgradeSession: false }).then(() => {
      this.setPhase("error", msg);
    });
  }

  async queueSend(deviceId, bytes, expectedToken = this.connectionToken) {
    if (
      expectedToken !== this.connectionToken ||
      !this.writeChar ||
      !this.writeQueue ||
      this.writeQueue.closed ||
      this.writeQueue.frozen ||
      deviceId !== this.activeDeviceId
    ) {
      throw new Error("BLE 写特征未就绪或通道已冻结");
    }
    const char = this.writeChar;
    const mode = this.writeMode;
    const queue = this.writeQueue;
    const res = await queue.enqueue(bytes, slice => {
      if (expectedToken !== this.connectionToken) {
        throw new Error("BLE 会话已切换，取消旧通道写入");
      }
      if (mode === "writeWithoutResponse" && typeof char.writeValueWithoutResponse === "function") {
        return char.writeValueWithoutResponse(slice);
      }
      if (typeof char.writeValueWithResponse === "function") {
        return char.writeValueWithResponse(slice);
      }
      return char.writeValue(slice);
    });
    this.accumulateChannelTransportStats(queue);
    return res;
  }

  canStartUpgrade() {
    return Boolean(
      this.protocolReady &&
      this.authVerified &&
      this.firmware &&
      !this.isImporting() &&
      !this.startingUpgrade &&
      !this.updating &&
      this.phase !== "awaiting_loader_gesture"
    );
  }

  async enforceLoaderCorrelationGate({
    entryMode,
    loaderName,
    candidateInfo,
    baseline,
    reconnectInfo = null,
    lockedFirmware = null,
    confirmAmbiguousLoader
  }) {
    if (!candidateInfo?.isMandatoryUpgrade) {
      throw new Error(
        `所选设备 "${loaderName}" 处于普通应用模式（非升级引导器 Loader）。若现场有多台设备，请先将其他邻板断电隔离，仅保留待升级样机后重新选择恢复引导器。`
      );
    }

    const evalRes = evaluateTargetCorrelation({
      baseline,
      candidate: candidateInfo,
      reconnectInfo,
      mode: "loader"
    });

    if (evalRes.status === "conflict") {
      this.recordEvidence("loader_correlation_rejected", {
        entryMode,
        loaderName,
        reason: evalRes.reason,
        identitySource: evalRes.identitySource,
        expectedEdr: evalRes.expectedEdr,
        expectedBle: evalRes.expectedBle,
        candidateEdr: evalRes.candidateEdr,
        candidateBle: evalRes.candidateBle,
        missingFields: evalRes.missingFields,
        operatorConfirmed: false
      });
      throw new Error(
        `目标关联冲突 (${evalRes.reason})：恢复引导器身份 (EDR=${evalRes.candidateEdr || "空"}, BLE=${evalRes.candidateBle || "空"}, VID/PID=${candidateInfo.vid}/${candidateInfo.pid}) ` +
        `与待升级目标 (EDR=${evalRes.expectedEdr || "空"}, BLE=${evalRes.expectedBle || "空"}) 不一致，已阻止发送固件数据以防串板！`
      );
    }

    let operatorConfirmed = false;
    let finalIdentitySource = evalRes.identitySource;
    if (evalRes.status === "ambiguous") {
      if (typeof confirmAmbiguousLoader !== "function") {
        this.recordEvidence("loader_correlation_rejected", {
          entryMode,
          loaderName,
          reason: "missing_isolation_confirmation_callback",
          identitySource: evalRes.identitySource,
          missingFields: evalRes.missingFields,
          operatorConfirmed: false
        });
        throw new Error(
          `恢复引导器 "${loaderName}" 缺少可验证的同板身份关联 (${evalRes.reason}) 且未提供人工物理隔离确认回调，已停止升级。`
        );
      }

      const fw = lockedFirmware ?? this.firmware;
      const confirmed = await confirmAmbiguousLoader({
        entryMode,
        loaderName,
        reason: evalRes.reason,
        expectedMac: evalRes.expectedEdr || evalRes.expectedBle || "",
        expectedEdr: evalRes.expectedEdr,
        expectedBle: evalRes.expectedBle,
        candidateEdr: evalRes.candidateEdr,
        normalizedCandidateEdr: evalRes.normalizedCandidateEdr ?? evalRes.candidateEdr ?? "",
        candidateBle: evalRes.candidateBle,
        missingFields: evalRes.missingFields,
        firmwareName: fw?.name ?? "",
        firmwareSha256: fw?.sha256 ?? ""
      });

      if (!confirmed) {
        this.recordEvidence("loader_correlation_rejected", {
          roundId: this.activeRound?.roundId ?? "",
          entryMode,
          loaderName,
          matchStatus: evalRes.status,
          reason: "operator_declined_isolation_confirmation",
          identitySource: evalRes.identitySource,
          candidateEdr: evalRes.candidateEdr,
          normalizedCandidateEdr: evalRes.normalizedCandidateEdr ?? evalRes.candidateEdr ?? "",
          expectedEdr: evalRes.expectedEdr,
          missingFields: evalRes.missingFields,
          operatorConfirmed: false
        });
        throw new Error("因无法唯一确认恢复引导器同板身份，操作员未确认单目标隔离，已停止发送固件数据。");
      }
      operatorConfirmed = true;
      finalIdentitySource = "operator_isolated_confirmation";
    }

    const record = {
      roundId: this.activeRound?.roundId ?? "",
      entryMode,
      loaderName,
      matchStatus: evalRes.status,
      correlationVerdict: evalRes.sameBoardProof
        ? "machine_same_board_proof"
        : (operatorConfirmed ? "operator_isolation_confirmed" : "unverified"),
      identitySource: finalIdentitySource,
      sameBoardProof: evalRes.sameBoardProof,
      heuristicClue: evalRes.heuristicClue || "",
      expectedEdr: evalRes.expectedEdr,
      expectedBle: evalRes.expectedBle,
      sdkReconnectBle: evalRes.sdkReconnectBle,
      candidateEdr: evalRes.candidateEdr,
      normalizedCandidateEdr: evalRes.normalizedCandidateEdr ?? evalRes.candidateEdr ?? "",
      candidateBle: evalRes.candidateBle,
      missingFields: evalRes.missingFields,
      placeholderFields: evalRes.placeholderFields,
      operatorConfirmed
    };
    if (this.activeRound) {
      this.activeRound.loaderCorrelations.push(record);
    }
    this.recordEvidence("loader_correlation_accepted", record);
    return record;
  }

  async startUpgrade({
    expectedTargetMac = "",
    expectedFirmwareSha256 = "",
    expectedDeviceId = "",
    confirmAmbiguousLoader
  } = {}) {
    if (this.startingUpgrade) {
      throw new Error("蓝牙升级启动处理中，请勿重复点击");
    }
    if (!this.canStartUpgrade()) {
      throw new Error("请先连接并认证蓝牙芯片，且完成导入有效的 .ufw 固件文件");
    }
    this.assertNoExternalConflict?.("蓝牙固件升级");

    this.startingUpgrade = true;
    try {
      // Lock an immutable copy of the currently selected firmware BEFORE any async suspension.
      const sourceFw = this.firmware;
      if (expectedFirmwareSha256 && sourceFw.sha256 !== expectedFirmwareSha256) {
        throw new Error("确认弹窗期间已更换或重选 .ufw 固件包，已取消本次升级以防误刷");
      }
      if (expectedDeviceId && this.deviceInfo?.deviceId && this.deviceInfo.deviceId !== expectedDeviceId) {
        throw new Error("确认弹窗期间蓝牙连接目标已切换，已取消本次升级");
      }

      const lockedBytes = sourceFw.bytes.slice();
      const currentHash = await sha256Hex(lockedBytes);
      if (currentHash !== sourceFw.sha256) {
        throw new Error("所选 .ufw 固件内容在导入后发生变化，请重新导入");
      }
      if (!this.protocolReady || !this.authVerified || !this.deviceInfo) {
        throw new Error("蓝牙 BLE 认证连接已失效，请重新连接");
      }
      this.assertNoExternalConflict?.("蓝牙固件升级");

      const lockedFirmware = Object.freeze({
        name: sourceFw.name,
        size: lockedBytes.byteLength,
        sha256: sourceFw.sha256,
        bytes: lockedBytes,
        approved: Boolean(sourceFw.approved),
        metadataBound: Boolean(sourceFw.metadataBound),
        metadataSource: sourceFw.metadataSource || "none",
        product: sourceFw.product || "",
        expectedVersion: sourceFw.expectedVersion || "",
        expectedVersionCode: sourceFw.expectedVersionCode ?? null,
        compatibility: sourceFw.compatibility || ""
      });

      const normalizedExpected = normalizeMac(expectedTargetMac);
      const devSnapshot = { ...this.deviceInfo };
      const devNormEdr = normalizeMac(devSnapshot.edrAddr);
      const devNormBle = normalizeMac(devSnapshot.bleAddr);
      const rawDevEdr = String(devSnapshot.rawEdrAddr ?? devSnapshot.edrAddr ?? "").trim();
      const rawDevBle = String(devSnapshot.rawBleAddr ?? devSnapshot.bleAddr ?? "").trim();

      if (normalizedExpected && devNormEdr && devNormEdr !== normalizedExpected) {
        throw new Error(
          `目标蓝牙身份不匹配：当前连接芯片 MAC 为 ${devNormEdr}，与期望目标 ${normalizedExpected} 不一致，已阻止升级。`
        );
      }

      const normInitialVer = normalizeTargetVersion(
        devSnapshot.rawVersionName ?? devSnapshot.versionName,
        devSnapshot.versionCode,
        devSnapshot.isMandatoryUpgrade
      );

      const roundId = `ota-round-${++this.roundSeq}-${Date.now()}`;
      const baseline = Object.freeze({
        roundId,
        startedAt: new Date().toISOString(),
        initialDeviceName: devSnapshot.deviceName,
        initialVersion: devSnapshot.isMandatoryUpgrade ? "" : normInitialVer.versionName,
        initialDisplayVersion: normInitialVer.displayVersion,
        initialVersionCode: devSnapshot.isMandatoryUpgrade ? 0 : normInitialVer.versionCode,
        initialVersionKnown: normInitialVer.versionKnown,
        startedFromLoader: Boolean(devSnapshot.isMandatoryUpgrade),
        edrAddr: devNormEdr || normalizedExpected,
        bleAddr: devNormBle,
        rawEdrAddr: rawDevEdr,
        rawBleAddr: rawDevBle,
        handoffExpectedEdrAddr: normalizedExpected,
        vid: devSnapshot.vid,
        pid: devSnapshot.pid,
        firmwareName: lockedFirmware.name,
        firmwareSize: lockedFirmware.size,
        firmwareSha256: lockedFirmware.sha256,
        firmwareApproved: lockedFirmware.approved,
        firmwareMetadataBound: lockedFirmware.metadataBound,
        firmwareMetadataSource: lockedFirmware.metadataSource,
        expectedVersion: lockedFirmware.expectedVersion,
        expectedVersionCode: lockedFirmware.expectedVersionCode
      });

      const round = {
        roundId,
        sdkToken: 0,
        usesHostBridge: Boolean(this.activeConnectionUsesHostBridge && this.hostBleSupported),
        baseline,
        lockedFirmware,
        sdkCompleted: false,
        firmwareBytesReadBySdk: 0,
        verdict: "in_progress",
        verification: null,
        loaderCorrelations: [],
        transportStats: {
          packetsSent: 0,
          bytesSent: 0,
          retries: 0,
          fallback20BTriggers: 0,
          writeTimeouts: 0,
          writeErrors: 0,
          peakInFlightCount: 0
        }
      };

      // Unified P0-1 gate: direct recovery when starting directly on a Mandatory Loader
      // MUST pass the exact same target correlation & isolation confirmation check!
      if (devSnapshot.isMandatoryUpgrade) {
        this.activeRound = round;
        const directBaseline = {
          edrAddr: normalizedExpected,
          bleAddr: "",
          vid: 0,
          pid: 0
        };
        try {
          await this.enforceLoaderCorrelationGate({
            entryMode: "direct_loader_recovery",
            loaderName: devSnapshot.deviceName,
            candidateInfo: devSnapshot,
            baseline: directBaseline,
            reconnectInfo: null,
            lockedFirmware,
            confirmAmbiguousLoader
          });
        } catch (gateErr) {
          this.activeRound = null;
          throw gateErr;
        }
      }

      this.assertNoExternalConflict?.("蓝牙固件升级");
      if (typeof this.beforeBleSession === "function") {
        await this.beforeBleSession();
      }
      this.assertNoExternalConflict?.("蓝牙固件升级");
      if (!this.protocolReady || !this.authVerified || !this.activeDeviceId) {
        this.activeRound = null;
        throw new Error("启动前蓝牙 BLE 连接已断开，请重新连接");
      }

      this.autoRelayConfirmAmbiguousLoader = confirmAmbiguousLoader ?? null;
      this.activeRound = round;
      this.targetBaseline = baseline;
      this.updating = true;
      this.expectingLoaderDisconnect = false;
      this.pendingLoaderCallback = null;
      this.pendingReconnectInfo = null;
      if (this.sessionTimer) clearTimeout(this.sessionTimer);
      this.sessionTimer = setTimeout(() => {
        if (this.updating && this.activeRound?.roundId === round.roundId) {
          this.failUpgrade(OtaError.ERR_OTA_CMD_TIMEOUT, "蓝牙 OTA 会话达到 30 分钟安全上限，已中止");
        }
      }, BLE_SESSION_DEADLINE_MS);
      this.sessionTimer.unref?.();

      this.recordEvidence("ota_started", baseline);
      this.beginSdkOtaOnCurrentDevice(round);
    } finally {
      this.startingUpgrade = false;
    }
  }

  beginSdkOtaOnCurrentDevice(round = this.activeRound) {
    if (!round) {
      throw new Error("缺少有效的升级轮次上下文");
    }
    const sdkToken = ++this.sdkCallbackToken;
    round.sdkToken = sdkToken;
    const isCurrentRound = () => this.sdkCallbackToken === sdkToken && this.activeRound?.roundId === round.roundId;

    const otaDev = new JlOtaDevice(this.activeDeviceId);
    const config = new OtaConfig();
    config.communicationWay = OtaConfig.COMMUNICATION_WAY_BLE;
    config.isSupportNewRebootWay = true;

    const cb = new OTAUpgradeCallback();
    cb.onStartOTA = () => {
      if (!isCurrentRound()) return;
      this.setPhase("upgrading", "正在校验升级头与设备升级条件…", { progress: 0, stageType: "prepare" });
    };
    cb.onReadData = (offset, size) => {
      if (!isCurrentRound()) return new Uint8Array(0);
      const bytes = round.lockedFirmware.bytes;
      if (offset < 0 || size <= 0 || offset >= bytes.byteLength) {
        return new Uint8Array(0);
      }
      const slice = bytes.slice(offset, Math.min(bytes.byteLength, offset + size));
      round.firmwareBytesReadBySdk += slice.byteLength;
      return slice;
    };
    cb.onProgress = (type, progress) => {
      if (!isCurrentRound()) return;
      const pct = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
      const isLoaderStage = type === UpgradeType.UPGRADE_TYPE_CHECK_FILE;
      const stageLabel = isLoaderStage ? "阶段 1/2：正在装载升级引导器 (Loader)" : "阶段 2/2：正在写入蓝牙主固件 (.ufw)";
      this.setPhase("upgrading", `${stageLabel} · ${pct}%`, {
        progress: pct,
        stageType: isLoaderStage ? "loader" : "firmware"
      });
    };
    cb.onNeedReconnect = (reConnectMsg, reconnectCallback) => {
      if (!isCurrentRound()) return;
      this.accumulateChannelTransportStats();
      this.expectingLoaderDisconnect = true;
      this.pendingReconnectInfo = {
        deviceBleMac: normalizeMac(reConnectMsg?.deviceBleMac),
        deviceSppMac: normalizeMac(reConnectMsg?.deviceSppMac),
        isSupportNewReconnectADV: Boolean(reConnectMsg?.isSupportNewReconnectADV)
      };
      this.pendingLoaderCallback = reconnectCallback;
      this.recordEvidence("awaiting_loader_reconnect", this.pendingReconnectInfo);
      void this.disconnectGatt("enter_loader", { keepUpgradeSession: true, preserveRound: true }).then(() => {
        if (!isCurrentRound()) return;
        if (round.usesHostBridge && this.hostBleSupported) {
          this.setPhase(
            "awaiting_loader_gesture",
            "阶段 1 引导器已写入并切换至恢复态，正在通过本机 BLE 自动重连升级引导器 (Loader) 继续阶段 2…",
            { progress: 0, stageType: "awaiting_loader" }
          );
          void this._autoReconnectLoaderViaHostBridge(round);
        } else {
          this.setPhase(
            "awaiting_loader_gesture",
            "阶段 1 引导器已写入并切换至恢复态！请点击【阶段 2：选择升级引导器 (Loader) 继续写入】，在浏览器弹窗中选择目标恢复引导设备继续。",
            { progress: 0, stageType: "awaiting_loader" }
          );
        }
      });
    };
    cb.onStopOTA = () => {
      if (!isCurrentRound()) return;
      this.accumulateChannelTransportStats();
      const stats = { ...round.transportStats };
      round.sdkCompleted = true;
      round.verdict = "awaiting_post_reboot_verify";
      this.updating = false;
      this.expectingLoaderDisconnect = false;
      this.pendingLoaderCallback = null;
      if (this.sessionTimer) {
        clearTimeout(this.sessionTimer);
        this.sessionTimer = null;
      }
      this.recordEvidence("firmware_transfer_completed_rebooting", stats);
      void this.disconnectGatt("ota_reboot", { keepUpgradeSession: false, preserveRound: true }).then(() => {
        if (this.activeRound?.roundId !== round.roundId) return;
        if (round.usesHostBridge && this.hostBleSupported) {
          this.setPhase(
            "awaiting_post_reboot_verify",
            "固件刷写完成并已向蓝牙芯片发送重启命令！正在等待芯片重启并自动重连核验新版本…",
            { progress: 100, stats }
          );
          void this._autoVerifyAfterRebootViaHostBridge(round);
        } else {
          this.setPhase(
            "awaiting_post_reboot_verify",
            "固件刷写完成并已向蓝牙芯片发送重启命令！请等待约 2–3 秒后点击【升级后重连核验新版本】，读取正常态版本号完成最终验收。",
            { progress: 100, stats }
          );
        }
      });
    };
    cb.onCancelOTA = () => {
      if (!isCurrentRound()) return;
      this.failUpgrade(OtaError.ERR_OTA_USE_CANCEL, "蓝牙 OTA 升级已取消");
    };
    cb.onError = (code, message) => {
      if (!isCurrentRound()) return;
      if (code === OtaError.ERR_OTA_RECONNECT_DEVICE_TIMEOUT && this.phase === "awaiting_loader_gesture") {
        this.pendingLoaderCallback = null;
        this.recordEvidence("loader_reconnect_window_extended", { code, message });
        this.setPhase(
          "awaiting_loader_gesture",
          "引导器等待窗口已超过 80 秒，设备仍停留在单备份恢复引导器模式。点击【阶段 2：选择升级引导器 (Loader) 继续写入】将经同一防串板核验后直接恢复写入。"
        );
        return;
      }
      this.failUpgrade(code, message);
    };

    this.otaWrapper.startOTA(otaDev, config, cb);
  }

  async _autoReconnectLoaderViaHostBridge(round) {
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    await wait(1400);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      if (this.activeRound?.roundId !== round.roundId || this.phase !== "awaiting_loader_gesture") {
        return;
      }
      if (!this.selectingDevice && !this.connectingBle) {
        try {
          await this.selectAndConnect({
            forLoaderRelay: true,
            confirmAmbiguousLoader: this.autoRelayConfirmAmbiguousLoader ?? undefined
          });
          return;
        } catch {
          // Wait and retry while chip transitions into Loader advertising.
        }
      }
      await wait(1500);
    }
  }

  async _autoVerifyAfterRebootViaHostBridge(round) {
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    await wait(2400);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      if (this.activeRound?.roundId !== round.roundId || this.phase !== "awaiting_post_reboot_verify") {
        return;
      }
      if (!this.selectingDevice && !this.connectingBle) {
        try {
          await this.selectAndConnect({
            forPostRebootVerify: true,
            confirmAmbiguousReadback: this.autoVerifyConfirmAmbiguousReadback ?? undefined
          });
          return;
        } catch {
          // Wait and retry while AC6323A finishes rebooting into normal app mode.
        }
      }
      await wait(1800);
    }
  }

  async verifyAndResumeLoaderRelay(loaderDeviceId, loaderName, info, confirmAmbiguousLoader) {
    const entryMode = this.pendingLoaderCallback ? "stage2_loader_relay" : "extended_window_loader_recovery";
    try {
      await this.enforceLoaderCorrelationGate({
        entryMode,
        loaderName,
        candidateInfo: info,
        baseline: this.activeRound?.baseline ?? this.targetBaseline,
        reconnectInfo: this.pendingReconnectInfo,
        lockedFirmware: this.activeRound?.lockedFirmware ?? this.firmware,
        confirmAmbiguousLoader
      });
    } catch (error) {
      await this.disconnectGatt("loader_correlation_blocked", {
        keepUpgradeSession: true,
        preserveRound: true
      });
      throw error;
    }

    this.expectingLoaderDisconnect = false;
    this.recordEvidence("loader_relay_resumed", {
      entryMode,
      loaderName,
      edrAddr: normalizeMac(info?.edrAddr),
      bleAddr: normalizeMac(info?.bleAddr)
    });

    if (this.pendingLoaderCallback) {
      const cb = this.pendingLoaderCallback;
      this.pendingLoaderCallback = null;
      cb.onResult(loaderDeviceId);
    } else {
      if (!this.activeRound) {
        if (!this.firmware) {
          throw new Error("缺少已锁定的 .ufw 固件包，无法继续引导器恢复");
        }
        const lockedBytes = this.firmware.bytes.slice();
        this.activeRound = {
          roundId: `ota-round-${++this.roundSeq}-${Date.now()}`,
          sdkToken: 0,
          baseline: this.targetBaseline ?? Object.freeze({}),
          lockedFirmware: Object.freeze({ ...this.firmware, bytes: lockedBytes }),
          sdkCompleted: false,
          firmwareBytesReadBySdk: 0,
          verdict: "in_progress",
          verification: null,
          loaderCorrelations: [],
          transportStats: {
            packetsSent: 0,
            bytesSent: 0,
            retries: 0,
            fallback20BTriggers: 0,
            writeTimeouts: 0,
            writeErrors: 0,
            peakInFlightCount: 0
          }
        };
      }
      this.updating = true;
      this.beginSdkOtaOnCurrentDevice(this.activeRound);
    }
  }

  verifyPostRebootReadback(deviceName, info, { readbackIsolationConfirmed = false } = {}) {
    const readbackEdrAddr = normalizeMac(info?.edrAddr);
    const readbackBleAddr = normalizeMac(info?.bleAddr);
    const rawReadbackEdrAddr = String(info?.rawEdrAddr ?? info?.edrAddr ?? "").trim();
    const rawReadbackBleAddr = String(info?.rawBleAddr ?? info?.bleAddr ?? "").trim();
    const normVer = normalizeTargetVersion(
      info?.rawVersionName ?? info?.versionName,
      info?.versionCode,
      Boolean(info?.isMandatoryUpgrade)
    );

    const rawReadback = {
      deviceName: String(deviceName ?? ""),
      isMandatoryUpgrade: Boolean(info?.isMandatoryUpgrade),
      versionName: normVer.versionName,
      versionCode: normVer.versionCode,
      versionKnown: normVer.versionKnown,
      displayVersion: normVer.displayVersion,
      edrAddr: readbackEdrAddr,
      bleAddr: readbackBleAddr,
      rawEdrAddr: rawReadbackEdrAddr,
      rawBleAddr: rawReadbackBleAddr,
      vid: Number(info?.vid) || 0,
      pid: Number(info?.pid) || 0
    };

    const round = this.activeRound;
    if (!round || !round.sdkCompleted) {
      this.recordEvidence("post_reboot_verify_failed", {
        reason: "round_not_completed",
        readback: rawReadback
      });
      this.setPhase(
        "verify_failed_incomplete_round",
        "升级后版本核验未通过：本轮 SDK 固件传输尚未完成，不能使用历史状态直接核验。"
      );
      throw new Error("本轮蓝牙固件传输尚未完成，无法执行升级后回读验收");
    }

    if (rawReadback.isMandatoryUpgrade) {
      round.verdict = "failed_still_in_loader";
      round.verification = null;
      this.recordEvidence("post_reboot_verify_failed", {
        reason: "still_in_loader",
        readback: rawReadback
      });
      this.setPhase(
        "verify_still_in_loader",
        `设备 "${deviceName}" 仍停留在恢复引导器 (Mandatory Loader) 状态，尚未正常启动应用固件。`
      );
      throw new Error(`设备 "${deviceName}" 仍处于恢复引导器 (Mandatory Loader) 状态，验收未通过`);
    }

    if (!normVer.versionKnown) {
      round.verdict = "failed_unknown_version";
      round.verification = null;
      this.recordEvidence("post_reboot_verify_failed", {
        reason: "unknown_readback_version",
        readback: rawReadback
      });
      this.setPhase(
        "verify_readback_failed",
        "升级后版本核验失败：回读到的正常态蓝牙版本号为空或未知 (0x0)，验收未通过。"
      );
      throw new Error("回读到的正常态蓝牙固件版本号为空或未知 (0x0)，验收未通过");
    }

    const corr = evaluateTargetCorrelation({
      baseline: round.baseline,
      candidate: rawReadback,
      reconnectInfo: null,
      mode: "post_reboot"
    });

    if (corr.status === "conflict") {
      round.verdict = "failed_target_conflict";
      round.verification = null;
      this.recordEvidence("post_reboot_verify_failed", {
        reason: "target_conflict",
        correlation: corr,
        readback: rawReadback
      });
      this.setPhase(
        "verify_target_mismatch",
        `重连回读身份冲突 (${corr.reason})：回读设备 (EDR=${readbackEdrAddr || "空"}, BLE=${readbackBleAddr || "空"}) 与本轮升级目标不一致！`
      );
      throw new Error(
        `重连回读身份不匹配：读回设备 (EDR=${readbackEdrAddr || "空"}, BLE=${readbackBleAddr || "空"}) 与升级前目标不是同一台设备！`
      );
    }

    const expectedVersion = round.lockedFirmware.expectedVersion || "";
    const expectedVersionCode = round.lockedFirmware.expectedVersionCode ?? null;
    if (!expectedVersion && !(expectedVersionCode > 0)) {
      round.verdict = "unverified_missing_expected_version";
      round.verification = null;
      this.recordEvidence("post_reboot_verify_unconfirmed", {
        reason: "missing_expected_version",
        readback: rawReadback
      });
      this.setPhase(
        "verify_missing_expected_version",
        `已回读正常态版本 v${normVer.displayVersion}，但本轮固件包未绑定批准的预期目标版本号，无法自动判定升级成功。`
      );
      throw new Error("所选固件包缺少批准的目标版本元数据，无法自动判定回读版本符合预期");
    }

    const nameMatches = expectedVersion
      ? (normVer.versionName === expectedVersion || (!normVer.versionName && expectedVersionCode > 0 && normVer.versionCode === expectedVersionCode))
      : true;
    const codeMatches = expectedVersionCode > 0
      ? (normVer.versionCode > 0 ? normVer.versionCode === expectedVersionCode : normVer.versionName === expectedVersion)
      : true;

    const sameAsInitial = !round.baseline.startedFromLoader && (
      (Boolean(round.baseline.initialVersion) && normVer.versionName === round.baseline.initialVersion) ||
      (round.baseline.initialVersionCode > 0 && normVer.versionCode > 0 && normVer.versionCode === round.baseline.initialVersionCode)
    );

    if (!nameMatches || !codeMatches) {
      const reason = sameAsInitial ? "still_old_version" : "unexpected_version";
      round.verdict = sameAsInitial ? "failed_still_old_version" : "failed_unexpected_version";
      round.verification = null;
      this.recordEvidence("post_reboot_verify_failed", {
        reason,
        expectedVersion,
        expectedVersionCode,
        readback: rawReadback
      });
      const expLabel = expectedVersion || formatRscpVersionCode(expectedVersionCode);
      const detail = sameAsInitial
        ? `回读版本仍为升级前旧版本 v${normVer.displayVersion}（预期目标版本 v${expLabel}），升级未生效！`
        : `回读版本 v${normVer.displayVersion} 与预期目标版本 v${expLabel} 不符，验收未通过！`;
      this.setPhase("verify_version_mismatch", detail);
      throw new Error(detail);
    }

    const baselineHadAddress = Boolean(round.baseline.edrAddr || round.baseline.bleAddr);
    if (corr.status !== "matched") {
      if (baselineHadAddress) {
        round.verdict = "failed_target_unknown";
        round.verification = null;
        this.recordEvidence("post_reboot_verify_failed", {
          reason: "target_unknown",
          correlation: corr,
          readback: rawReadback
        });
        this.setPhase(
          "verify_target_unknown",
          `重连回读目标身份无法确认：升级前目标 (EDR=${corr.expectedEdr || "空"}, BLE=${corr.expectedBle || "空"}) 与当前回读 (EDR=${readbackEdrAddr || "空"}, BLE=${readbackBleAddr || "空"}) 无法建立同板关联。`
        );
        throw new Error("重连回读设备缺少可与升级前目标关联的蓝牙地址，目标身份不明，验收未通过");
      }

      // No valid machine-verifiable baseline address (e.g. addressless or 00/FF placeholder Loader):
      // NEVER mark verified_complete or upgrade_verified! Require manual identity confirmation.
      const pendingVerification = Object.freeze({
        roundId: round.roundId,
        verifiedAt: new Date().toISOString(),
        verdict: "pending_manual_verification",
        autoPassed: false,
        sameBoardProof: null,
        readbackIsolationConfirmed: Boolean(readbackIsolationConfirmed),
        deviceName: rawReadback.deviceName,
        previousVersion: round.baseline.startedFromLoader
          ? "RECOVERY_LOADER"
          : (round.baseline.initialVersion || round.baseline.initialDisplayVersion || ""),
        previousVersionCode: round.baseline.initialVersionCode,
        newVersion: normVer.versionName,
        newDisplayVersion: normVer.displayVersion,
        newVersionCode: normVer.versionCode,
        expectedVersion,
        expectedVersionCode,
        edrAddr: readbackEdrAddr,
        bleAddr: readbackBleAddr,
        rawEdrAddr: rawReadbackEdrAddr,
        rawBleAddr: rawReadbackBleAddr,
        placeholderFields: corr.placeholderFields,
        targetIdentitySource: "unproven_no_baseline_address",
        metadataSource: round.lockedFirmware.metadataSource,
        packageApproved: Boolean(round.lockedFirmware.approved),
        firmwareName: round.lockedFirmware.name,
        firmwareSha256: round.lockedFirmware.sha256
      });
      round.verdict = "pending_manual_verification";
      round.verification = pendingVerification;
      this.recordEvidence("post_reboot_pending_manual_verification", pendingVerification);
      this.setPhase(
        "pending_manual_target_verification",
        `已回读正常态目标版本 v${normVer.displayVersion}（实测回读 EDR=${readbackEdrAddr || "空"}），但本轮起始基准缺少有效蓝牙地址，无法建立机器同板关联。请人工核对物理样机标识，禁止自动标为通过！`,
        { verification: pendingVerification, progress: 100 }
      );
      return pendingVerification;
    }

    const packageApproved = Boolean(round.lockedFirmware.approved);
    const verification = Object.freeze({
      roundId: round.roundId,
      verifiedAt: new Date().toISOString(),
      verdict: sameAsInitial
        ? "same_version_reflash"
        : (packageApproved ? "upgrade_verified" : "version_matched_unapproved_source"),
      autoPassed: !sameAsInitial && packageApproved,
      sameBoardProof: corr.sameBoardProof,
      readbackIsolationConfirmed: Boolean(readbackIsolationConfirmed),
      deviceName: rawReadback.deviceName,
      previousVersion: round.baseline.startedFromLoader
        ? "RECOVERY_LOADER"
        : (round.baseline.initialVersion || round.baseline.initialDisplayVersion || ""),
      previousVersionCode: round.baseline.initialVersionCode,
      newVersion: normVer.versionName,
      newDisplayVersion: normVer.displayVersion,
      newVersionCode: normVer.versionCode,
      expectedVersion,
      expectedVersionCode,
      edrAddr: readbackEdrAddr,
      bleAddr: readbackBleAddr,
      rawEdrAddr: rawReadbackEdrAddr,
      rawBleAddr: rawReadbackBleAddr,
      placeholderFields: corr.placeholderFields,
      targetIdentitySource: corr.identitySource,
      metadataSource: round.lockedFirmware.metadataSource,
      packageApproved,
      firmwareName: round.lockedFirmware.name,
      firmwareSha256: round.lockedFirmware.sha256
    });

    round.verdict = verification.verdict;
    round.verification = verification;

    if (sameAsInitial) {
      this.recordEvidence("post_reboot_same_version_reflash", verification);
      this.setPhase(
        "verified_same_version_reflash",
        `同版本重刷回读完成：设备处于正常态 v${normVer.displayVersion}（升级前后版本号相同，仅凭版本号无法单独证明发生过新版本变更）。`,
        { verification, progress: 100 }
      );
      return verification;
    }

    if (!packageApproved) {
      this.recordEvidence("post_reboot_version_matched_unapproved_source", verification);
      this.setPhase(
        "verified_unapproved_source",
        `身份与声明版本已核验，发布来源待确认：版本 ${verification.previousVersion || "未知"} → ${verification.newDisplayVersion}（当前固件来源：${verification.metadataSource} · SHA-256：${verification.firmwareSha256.slice(0, 16)}…，非受控批准渠道，仅作实验记录，不计入正式自动通过）`,
        { verification, progress: 100 }
      );
      return verification;
    }

    this.recordEvidence("post_reboot_version_verified", verification);
    this.setPhase(
      "verified_complete",
      `蓝牙固件升级并回读验证通过！版本：${verification.previousVersion || "未知"} → ${verification.newDisplayVersion}（实测回读 EDR: ${verification.edrAddr || "未上报"} · 同板依据: ${verification.targetIdentitySource}）`,
      { verification, progress: 100 }
    );
    return verification;
  }

  handleUnexpectedBleDisconnect(deviceId, deviceName) {
    this.accumulateChannelTransportStats();
    this.recordEvidence("ble_gatt_disconnected", {
      deviceName,
      phase: this.phase,
      updating: this.updating
    });
    if (this.updating) {
      void this.disconnectGatt("gatt_lost_during_ota", { keepUpgradeSession: true, preserveRound: true }).then(() => {
        if (this.updating && this.phase === "upgrading") {
          this.setPhase("upgrading", "BLE 连接已断开，正在等待升级协议判定（引导器切换或中断）…");
        }
      });
      return;
    }
    this.otaWrapper.onConnectStateDisconnect(new JlOtaDevice(deviceId));
    const keepPostRebootWait = this.phase === "awaiting_post_reboot_verify";
    void this.disconnectGatt("unexpected_disconnect", {
      keepUpgradeSession: false,
      preserveRound: true
    }).then(() => {
      if (!keepPostRebootWait) {
        this.setPhase("idle", "蓝牙 BLE 连接已断开");
      }
    });
  }

  failUpgrade(code, detail) {
    this.accumulateChannelTransportStats();
    this.sdkCallbackToken += 1;
    this.updating = false;
    this.expectingLoaderDisconnect = false;
    this.pendingLoaderCallback = null;
    if (this.sessionTimer) {
      clearTimeout(this.sessionTimer);
      this.sessionTimer = null;
    }
    if (this.activeRound) {
      this.activeRound.sdkCompleted = false;
      this.activeRound.verdict = "failed";
      this.activeRound.verification = null;
      this.activeRound.failure = {
        code: Number(code) || 0,
        detail: String(detail ?? "")
      };
    }
    const msg = `蓝牙固件升级失败 [0x${(Number(code) >>> 0).toString(16).toUpperCase()}]: ${detail}。若设备已进入单备份恢复引导器，请保持供电，点击【选择 BLE 设备并读取蓝牙版本】重新连接该设备后再次开始升级即可恢复。`;
    this.recordEvidence("ota_failed", { code, detail });
    void this.disconnectGatt("ota_error", { keepUpgradeSession: false, preserveRound: true }).then(() => {
      this.setPhase("interrupted_recovery", msg);
    });
  }

  async disconnectGatt(reason = "manual", { keepUpgradeSession = false, preserveRound = true } = {}) {
    this.connectionToken += 1;
    this.connectingBle = false;
    if (this.activeHandshakeReject) {
      const reject = this.activeHandshakeReject;
      this.activeHandshakeReject = null;
      reject(new Error("BLE 连接已关闭"));
    }
    this.accumulateChannelTransportStats();

    if (!keepUpgradeSession) {
      this.sdkCallbackToken += 1;
      if (this.updating && this.activeDeviceId) {
        try { this.otaWrapper.cancelOTA(new JlOtaDevice(this.activeDeviceId)); } catch { /* ignore */ }
      }
      this.updating = false;
      this.expectingLoaderDisconnect = false;
      this.pendingLoaderCallback = null;
      if (this.sessionTimer) {
        clearTimeout(this.sessionTimer);
        this.sessionTimer = null;
      }
      if (!preserveRound || reason === "manual") {
        if (this.activeRound && !this.activeRound.verification && this.activeRound.verdict === "in_progress") {
          this.activeRound.verdict = "aborted";
        }
      }
    }

    if (this.writeQueue) {
      this.writeQueue.clear();
      this.writeQueue = null;
    }
    if (this.notifyChar && this.notifyHandler) {
      try {
        this.notifyChar.removeEventListener("characteristicvaluechanged", this.notifyHandler);
      } catch { /* ignore */ }
    }
    if (this.activeDevice && this.disconnectHandler) {
      try {
        this.activeDevice.removeEventListener?.("gattserverdisconnected", this.disconnectHandler);
      } catch { /* ignore */ }
    }
    if (this.activeDeviceId) {
      const rcsp = this.rcspMap.get(this.activeDeviceId);
      if (rcsp) {
        try {
          rcsp.transmitDeviceState(new BtDevice(this.activeDeviceId), ConnectState.DISCONNECT);
          rcsp.setOnSendDataCallback(undefined);
          rcsp.destroy();
        } catch { /* ignore */ }
        this.rcspMap.delete(this.activeDeviceId);
      }
    }
    if (this.gattServer?.connected) {
      try { await this.gattServer.disconnect(); } catch { /* ignore */ }
    }
    this.gattServer = null;
    this.writeChar = null;
    this.notifyChar = null;
    this.notifyHandler = null;
    this.disconnectHandler = null;
    this.activeDevice = null;
    this.activeDeviceId = "";
    this.authVerified = false;
    this.protocolReady = false;
    this.isMandatoryLoader = false;
    if (!keepUpgradeSession) {
      this.deviceInfo = null;
    }
    if (reason === "manual") {
      this.setPhase("idle", "已断开蓝牙 BLE 升级通道");
    }
  }

  exportEvidenceReport(extra = {}) {
    this.accumulateChannelTransportStats();
    return {
      schema: "ntn-pc-bt-ota-evidence/v2",
      exportedAt: new Date().toISOString(),
      origin: typeof window !== "undefined" ? window.location?.origin : "node-test",
      userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "node-test",
      sdk: BtBleOtaController.sdkMetadata(),
      phase: this.phase,
      roundId: this.activeRound?.roundId ?? null,
      verdict: this.activeRound?.verdict ?? null,
      sdkCompleted: Boolean(this.activeRound?.sdkCompleted),
      firmwareBytesReadBySdk: this.activeRound?.firmwareBytesReadBySdk ?? 0,
      transportStats: this.activeRound?.transportStats ?? this.lastTransportStats ?? null,
      loaderCorrelations: this.activeRound?.loaderCorrelations ?? [],
      verification: this.activeRound?.verification ?? null,
      targetBaseline: this.activeRound?.baseline ?? this.targetBaseline,
      currentDeviceInfo: this.deviceInfo,
      firmware: this.publicFirmwareSummary(),
      ...extra,
      events: [...this.evidenceEvents]
    };
  }
}
