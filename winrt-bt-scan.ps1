# Copyright (c) 2026, youyoutech.
# SPDX-License-Identifier: Apache-2.0
param(
  [int]$DurationMs = 2000
)

$ErrorActionPreference = "Stop"

try {
  $null = [Windows.Devices.Bluetooth.Advertisement.BluetoothLEAdvertisementWatcher, Windows.Devices.Bluetooth, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Bluetooth.BluetoothDevice, Windows.Devices.Bluetooth, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Enumeration.DeviceInformation, Windows.Devices.Enumeration, ContentType = WindowsRuntime]
} catch {
  Write-Output '{"supported":false,"platform":"win32","error":"WinRT Bluetooth unavailable","devices":[]}'
  exit 0
}

$winRtAsm = [Windows.Devices.Bluetooth.Advertisement.BluetoothLEAdvertisementWatcher].Assembly.Location
$enumAsm = [Windows.Devices.Enumeration.DeviceInformation].Assembly.Location
$foundationAsm = [Windows.Foundation.IAsyncOperation[object]].Assembly.Location
$runtimeDir = [System.Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()
$runtimeDll = Join-Path $runtimeDir "System.Runtime.dll"
$winRtInteropDll = Join-Path $runtimeDir "System.Runtime.InteropServices.WindowsRuntime.dll"
$winRtSysDll = Join-Path $runtimeDir "System.Runtime.WindowsRuntime.dll"
$cscPath = Join-Path $runtimeDir "csc.exe"

if (-not (Test-Path $cscPath)) {
  Write-Output '{"supported":false,"platform":"win32","error":"csc.exe unavailable","devices":[]}'
  exit 0
}

$code = @'
using System;
using System.Collections.Generic;
using System.Text;
using System.Threading;
using Windows.Devices.Bluetooth;
using Windows.Devices.Bluetooth.Advertisement;
using Windows.Devices.Enumeration;
using Windows.Foundation;

public static class NtnWinRtScanner {
  public sealed class ScanEntry {
    public ulong Address;
    public string Mac;
    public string Name = "";
    public string ClassicName = "";
    public string AddressType = "";
    public int Rssi = -127;
    public bool Paired = false;
    public bool HasBleAdv = false;
    public bool HasClassic = false;
    public HashSet<string> Uuids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    public HashSet<string> ManufacturerIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
  }

  private static string FormatMac(ulong addr) {
    if (addr == 0) return "";
    byte[] bytes = new byte[6];
    for (int i = 0; i < 6; i++) {
      bytes[5 - i] = (byte)((addr >> (i * 8)) & 0xFF);
    }
    return string.Format("{0:X2}:{1:X2}:{2:X2}:{3:X2}:{4:X2}:{5:X2}",
      bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
  }

  private static T AwaitWinRt<T>(IAsyncOperation<T> op, int timeoutMs) {
    ManualResetEventSlim done = new ManualResetEventSlim(false);
    Exception err = null;
    T result = default(T);
    op.Completed = (asyncInfo, status) => {
      try {
        if (status == AsyncStatus.Completed) {
          result = asyncInfo.GetResults();
        } else if (status == AsyncStatus.Error) {
          err = asyncInfo.ErrorCode;
        }
      } catch (Exception ex) {
        err = ex;
      } finally {
        done.Set();
      }
    };
    if (!done.Wait(timeoutMs)) {
      throw new TimeoutException("WinRT operation timed out");
    }
    if (err != null) throw err;
    return result;
  }

  private static bool IsNtnCandidate(ScanEntry e) {
    if (!string.IsNullOrEmpty(e.Name)) {
      if (e.Name.StartsWith("NTN", StringComparison.OrdinalIgnoreCase) ||
          e.Name.StartsWith("JL", StringComparison.OrdinalIgnoreCase)) {
        return true;
      }
    }
    if (!string.IsNullOrEmpty(e.ClassicName)) {
      if (e.ClassicName.StartsWith("NTN", StringComparison.OrdinalIgnoreCase) ||
          e.ClassicName.StartsWith("JL", StringComparison.OrdinalIgnoreCase)) {
        return true;
      }
    }
    if (e.Uuids.Contains("0000af30-0000-1000-8000-00805f9b34fb") ||
        e.Uuids.Contains("0000ae00-0000-1000-8000-00805f9b34fb")) {
      return true;
    }
    if (e.ManufacturerIds.Contains("0x05D6")) {
      return true;
    }
    return false;
  }

  private static string JsonEscape(string s) {
    if (s == null) return "";
    StringBuilder sb = new StringBuilder(s.Length + 8);
    foreach (char c in s) {
      if (c == '\\') sb.Append("\\\\");
      else if (c == '"') sb.Append("\\\"");
      else if (c == '\r') sb.Append("\\r");
      else if (c == '\n') sb.Append("\\n");
      else if (c == '\t') sb.Append("\\t");
      else if (c < 32) sb.AppendFormat("\\u{0:X4}", (int)c);
      else sb.Append(c);
    }
    return sb.ToString();
  }

  public static string ScanJson(int durationMs) {
    object gate = new object();
    int totalBlePackets = 0;
    Dictionary<ulong, ScanEntry> map = new Dictionary<ulong, ScanEntry>();
    BluetoothLEAdvertisementWatcher watcher = new BluetoothLEAdvertisementWatcher();
    watcher.ScanningMode = BluetoothLEScanningMode.Active;

    watcher.Received += (sender, args) => {
      try {
        lock (gate) {
          totalBlePackets++;
          ScanEntry entry;
          if (!map.TryGetValue(args.BluetoothAddress, out entry)) {
            entry = new ScanEntry();
            entry.Address = args.BluetoothAddress;
            entry.Mac = FormatMac(args.BluetoothAddress);
            map[args.BluetoothAddress] = entry;
          }
          entry.HasBleAdv = true;
          entry.Rssi = Math.Max(entry.Rssi, args.RawSignalStrengthInDBm);
          entry.AddressType = args.BluetoothAddressType.ToString();
          string localName = args.Advertisement.LocalName;
          if (!string.IsNullOrEmpty(localName)) {
            entry.Name = localName;
          }
          foreach (Guid g in args.Advertisement.ServiceUuids) {
            entry.Uuids.Add(g.ToString().ToLowerInvariant());
          }
          foreach (BluetoothLEManufacturerData m in args.Advertisement.ManufacturerData) {
            entry.ManufacturerIds.Add(string.Format("0x{0:X4}", m.CompanyId));
          }
        }
      } catch { }
    };

    var sw = System.Diagnostics.Stopwatch.StartNew();
    watcher.Start();
    int sleepMs = Math.Max(600, Math.Min(5000, durationMs));

    Thread classicThread = new Thread(() => {
      try {
        string[] selectors = new string[] {
          BluetoothDevice.GetDeviceSelectorFromPairingState(true),
          BluetoothDevice.GetDeviceSelectorFromPairingState(false)
        };
        foreach (string sel in selectors) {
          DeviceInformationCollection devs = AwaitWinRt(DeviceInformation.FindAllAsync(sel), sleepMs);
          if (devs == null) continue;
          foreach (DeviceInformation di in devs) {
            if (string.IsNullOrEmpty(di.Name) ||
                (!di.Name.StartsWith("NTN", StringComparison.OrdinalIgnoreCase) &&
                 !di.Name.StartsWith("JL", StringComparison.OrdinalIgnoreCase))) {
              continue;
            }
            BluetoothDevice btDev = null;
            try {
              btDev = AwaitWinRt(BluetoothDevice.FromIdAsync(di.Id), 1200);
              if (btDev == null || btDev.BluetoothAddress == 0) continue;
              lock (gate) {
                ScanEntry entry;
                if (!map.TryGetValue(btDev.BluetoothAddress, out entry)) {
                  entry = new ScanEntry();
                  entry.Address = btDev.BluetoothAddress;
                  entry.Mac = FormatMac(btDev.BluetoothAddress);
                  map[btDev.BluetoothAddress] = entry;
                }
                entry.HasClassic = true;
                entry.Paired = btDev.DeviceInformation != null && btDev.DeviceInformation.Pairing != null && btDev.DeviceInformation.Pairing.IsPaired;
                if (string.IsNullOrEmpty(entry.ClassicName)) {
                  entry.ClassicName = btDev.Name ?? di.Name ?? "";
                }
              }
            } catch {
            } finally {
              if (btDev != null) btDev.Dispose();
            }
          }
        }
      } catch { }
    });
    classicThread.IsBackground = true;
    classicThread.Start();

    Thread.Sleep(sleepMs);
    watcher.Stop();
    classicThread.Join(300);
    sw.Stop();

    List<ScanEntry> filtered = new List<ScanEntry>();
    foreach (ScanEntry e in map.Values) {
      if (IsNtnCandidate(e)) filtered.Add(e);
    }
    filtered.Sort((a, b) => {
      int bleCmp = b.HasBleAdv.CompareTo(a.HasBleAdv);
      if (bleCmp != 0) return bleCmp;
      return b.Rssi.CompareTo(a.Rssi);
    });

    StringBuilder sb = new StringBuilder();
    sb.Append("{\"supported\":true,\"platform\":\"win32\",\"durationMs\":");
    sb.Append(sw.ElapsedMilliseconds);
    sb.Append(",\"totalBlePackets\":");
    sb.Append(totalBlePackets);
    sb.Append(",\"devices\":[");
    for (int i = 0; i < filtered.Count; i++) {
      ScanEntry e = filtered[i];
      if (i > 0) sb.Append(",");
      string displayName = !string.IsNullOrEmpty(e.Name) ? e.Name : e.ClassicName;
      sb.Append("{");
      sb.AppendFormat("\"name\":\"{0}\",", JsonEscape(displayName));
      sb.AppendFormat("\"classicName\":\"{0}\",", JsonEscape(e.ClassicName));
      sb.AppendFormat("\"mac\":\"{0}\",", JsonEscape(e.Mac));
      sb.AppendFormat("\"addressType\":\"{0}\",", JsonEscape(e.AddressType));
      sb.AppendFormat("\"rssi\":{0},", e.Rssi);
      sb.AppendFormat("\"hasBleAdv\":{0},", e.HasBleAdv ? "true" : "false");
      sb.AppendFormat("\"hasClassic\":{0},", e.HasClassic ? "true" : "false");
      sb.AppendFormat("\"paired\":{0},", e.Paired ? "true" : "false");
      sb.Append("\"uuids\":[");
      int ui = 0;
      foreach (string u in e.Uuids) {
        if (ui++ > 0) sb.Append(",");
        sb.AppendFormat("\"{0}\"", JsonEscape(u));
      }
      sb.Append("],\"manufacturerIds\":[");
      int mi = 0;
      foreach (string m in e.ManufacturerIds) {
        if (mi++ > 0) sb.Append(",");
        sb.AppendFormat("\"{0}\"", JsonEscape(m));
      }
      sb.Append("]}");
    }
    sb.Append("]}");
    return sb.ToString();
  }
}
'@

$shaBytes = [System.Security.Cryptography.SHA256]::Create().ComputeHash([System.Text.Encoding]::UTF8.GetBytes($code))
$hashPrefix = ([BitConverter]::ToString($shaBytes) -replace "-", "").Substring(0, 12).ToLowerInvariant()
$cacheDll = Join-Path $env:TEMP ("ntn-winrt-bt-scan-" + $hashPrefix + ".dll")

if (-not (Test-Path $cacheDll)) {
  $srcFile = Join-Path $env:TEMP ("ntn-winrt-bt-scan-" + $hashPrefix + ".cs")
  [System.IO.File]::WriteAllText($srcFile, $code, [System.Text.Encoding]::UTF8)
  $cscArgs = @(
    "/nologo",
    "/target:library",
    "/out:$cacheDll",
    "/r:$winRtAsm",
    "/r:$enumAsm",
    "/r:$foundationAsm"
  )
  if (Test-Path $runtimeDll) { $cscArgs += "/r:$runtimeDll" }
  if (Test-Path $winRtInteropDll) { $cscArgs += "/r:$winRtInteropDll" }
  if (Test-Path $winRtSysDll) { $cscArgs += "/r:$winRtSysDll" }
  $cscArgs += $srcFile
  $compileOut = & $cscPath @cscArgs 2>&1
  Remove-Item $srcFile -Force -ErrorAction SilentlyContinue
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $cacheDll)) {
    $msg = ($compileOut | Out-String).Trim() -replace '[\r\n]+', ' '
    $errObj = @{ supported = $false; platform = "win32"; error = "Compile failed: $msg"; devices = @() } | ConvertTo-Json -Compress
    Write-Output $errObj
    exit 0
  }
}

$null = [System.Reflection.Assembly]::LoadFrom($cacheDll)
$json = [NtnWinRtScanner]::ScanJson($DurationMs)
Write-Output $json
