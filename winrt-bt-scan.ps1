# Copyright (c) 2026, youyoutech.
# SPDX-License-Identifier: Apache-2.0
param(
  [int]$DurationMs = 2000,
  [switch]$GattWorker
)

$ErrorActionPreference = "Stop"

try {
  $null = [Windows.Devices.Bluetooth.Advertisement.BluetoothLEAdvertisementWatcher, Windows.Devices.Bluetooth, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Bluetooth.BluetoothDevice, Windows.Devices.Bluetooth, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Bluetooth.BluetoothLEDevice, Windows.Devices.Bluetooth, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Bluetooth.GenericAttributeProfile.GattDeviceService, Windows.Devices.Bluetooth, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Enumeration.DeviceInformation, Windows.Devices.Enumeration, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.DataWriter, Windows.Storage, ContentType = WindowsRuntime]
} catch {
  if ($GattWorker) {
    Write-Output '{"event":"ready","supported":false,"error":"WinRT Bluetooth unavailable"}'
  } else {
    Write-Output '{"supported":false,"platform":"win32","error":"WinRT Bluetooth unavailable","devices":[]}'
  }
  exit 0
}

$winRtAsm = [Windows.Devices.Bluetooth.Advertisement.BluetoothLEAdvertisementWatcher].Assembly.Location
$enumAsm = [Windows.Devices.Enumeration.DeviceInformation].Assembly.Location
$storageAsm = [Windows.Storage.Streams.DataWriter].Assembly.Location
$foundationAsm = [Windows.Foundation.IAsyncOperation[object]].Assembly.Location
$runtimeDir = [System.Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()
$runtimeDll = Join-Path $runtimeDir "System.Runtime.dll"
$winRtInteropDll = Join-Path $runtimeDir "System.Runtime.InteropServices.WindowsRuntime.dll"
$winRtSysDll = Join-Path $runtimeDir "System.Runtime.WindowsRuntime.dll"
$cscPath = Join-Path $runtimeDir "csc.exe"

if (-not (Test-Path $cscPath)) {
  if ($GattWorker) {
    Write-Output '{"event":"ready","supported":false,"error":"csc.exe unavailable"}'
  } else {
    Write-Output '{"supported":false,"platform":"win32","error":"csc.exe unavailable","devices":[]}'
  }
  exit 0
}

$code = @'
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;
using Windows.Devices.Bluetooth;
using Windows.Devices.Bluetooth.Advertisement;
using Windows.Devices.Bluetooth.GenericAttributeProfile;
using Windows.Devices.Enumeration;
using Windows.Foundation;
using Windows.Storage.Streams;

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

  public static string FormatMac(ulong addr) {
    if (addr == 0) return "";
    byte[] bytes = new byte[6];
    for (int i = 0; i < 6; i++) {
      bytes[5 - i] = (byte)((addr >> (i * 8)) & 0xFF);
    }
    return string.Format("{0:X2}:{1:X2}:{2:X2}:{3:X2}:{4:X2}:{5:X2}",
      bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
  }

  public static ulong ParseMac(string mac) {
    if (string.IsNullOrEmpty(mac)) return 0;
    StringBuilder hex = new StringBuilder(12);
    foreach (char c in mac) {
      if ((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
        hex.Append(c);
      }
    }
    if (hex.Length != 12) return 0;
    ulong val;
    if (!ulong.TryParse(hex.ToString(), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out val)) {
      return 0;
    }
    return val;
  }

  public static T AwaitWinRt<T>(IAsyncOperation<T> op, int timeoutMs) {
    ManualResetEventSlim done = new ManualResetEventSlim(false);
    Exception err = null;
    T result = default(T);
    op.Completed = (asyncInfo, status) => {
      try {
        if (status == AsyncStatus.Completed) {
          result = asyncInfo.GetResults();
        } else if (status == AsyncStatus.Error) {
          err = asyncInfo.ErrorCode;
        } else {
          err = new OperationCanceledException("WinRT async status: " + status);
        }
      } catch (Exception ex) {
        err = ex;
      } finally {
        done.Set();
      }
    };
    if (!done.Wait(timeoutMs)) {
      try { op.Cancel(); } catch { }
      throw new TimeoutException("WinRT operation timed out (" + timeoutMs + " ms)");
    }
    if (err != null) throw err;
    return result;
  }

  private static bool IsNtnCandidate(ScanEntry e) {
    if (!string.IsNullOrEmpty(e.Name)) {
      if (e.Name.StartsWith("NTN", StringComparison.OrdinalIgnoreCase) ||
          e.Name.StartsWith("JL", StringComparison.OrdinalIgnoreCase) ||
          e.Name.IndexOf("OTA", StringComparison.OrdinalIgnoreCase) >= 0) {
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

  public static string JsonEscape(string s) {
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
    int sleepMs = Math.Max(1200, Math.Min(5000, durationMs));

    // Read paired Classic Bluetooth devices purely from Windows Registry (0 HCI radio paging / inquiry
    // so 100% of 2.4 GHz radio airtime stays dedicated to BluetoothLEAdvertisementWatcher).
    try {
      using (RegistryKey devRoot = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\BTHPORT\Parameters\Devices")) {
        if (devRoot != null) {
          foreach (string subName in devRoot.GetSubKeyNames()) {
            ulong addr = ParseMac(subName);
            if (addr == 0) continue;
            using (RegistryKey mk = devRoot.OpenSubKey(subName)) {
              if (mk == null) continue;
              object rawName = mk.GetValue("Name");
              string cName = "";
              if (rawName is byte[]) {
                byte[] nb = (byte[])rawName;
                int len = nb.Length;
                while (len > 0 && nb[len - 1] == 0) len--;
                if (len > 0) cName = Encoding.UTF8.GetString(nb, 0, len).Trim();
              } else if (rawName != null) {
                cName = rawName.ToString().Trim();
              }
              if (string.IsNullOrEmpty(cName) ||
                  (!cName.StartsWith("NTN", StringComparison.OrdinalIgnoreCase) &&
                   !cName.StartsWith("JL", StringComparison.OrdinalIgnoreCase))) {
                continue;
              }
              lock (gate) {
                ScanEntry entry;
                if (!map.TryGetValue(addr, out entry)) {
                  entry = new ScanEntry();
                  entry.Address = addr;
                  entry.Mac = FormatMac(addr);
                  map[addr] = entry;
                }
                entry.HasClassic = true;
                entry.Paired = true;
                if (string.IsNullOrEmpty(entry.ClassicName)) {
                  entry.ClassicName = cName;
                }
              }
            }
          }
        }
      }
    } catch { }

    Thread.Sleep(sleepMs);
    watcher.Stop();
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
      sb.AppendFormat("\"bleName\":\"{0}\",", JsonEscape(e.Name));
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

public static class NtnWinRtBleGattWorker {
  private static readonly Guid SVC_RCSP = new Guid("0000ae00-0000-1000-8000-00805f9b34fb");
  private static readonly Guid CHR_WRITE = new Guid("0000ae01-0000-1000-8000-00805f9b34fb");
  private static readonly Guid CHR_NOTIFY = new Guid("0000ae02-0000-1000-8000-00805f9b34fb");

  private static readonly object outGate = new object();
  private static readonly object stateGate = new object();
  private static int sessionCounter = 0;
  private static string activeSessionId = "";
  private static BluetoothLEDevice activeDev = null;
  private static GattDeviceService activeSvc = null;
  private static GattCharacteristic activeWriteChar = null;
  private static GattCharacteristic activeNotifyChar = null;
  private static TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs> activeNotifyHandler = null;
  private static TypedEventHandler<BluetoothLEDevice, object> activeConnHandler = null;

  private static void EmitLine(string json) {
    lock (outGate) {
      Console.Out.WriteLine(json);
      Console.Out.Flush();
    }
  }

  private static string BytesToHex(byte[] data) {
    if (data == null || data.Length == 0) return "";
    char[] c = new char[data.Length * 2];
    const string hex = "0123456789abcdef";
    for (int i = 0; i < data.Length; i++) {
      int b = data[i];
      c[i * 2] = hex[b >> 4];
      c[i * 2 + 1] = hex[b & 0x0F];
    }
    return new string(c);
  }

  private static byte[] HexToBytes(string hex) {
    if (string.IsNullOrEmpty(hex)) return new byte[0];
    string clean = hex.Trim();
    if ((clean.Length & 1) != 0) throw new ArgumentException("Odd hex length");
    byte[] outBytes = new byte[clean.Length / 2];
    for (int i = 0; i < outBytes.Length; i++) {
      outBytes[i] = byte.Parse(clean.Substring(i * 2, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
    }
    return outBytes;
  }

  private static string ExtractField(string line, string key) {
    string token = "\"" + key + "\"";
    int idx = line.IndexOf(token, StringComparison.Ordinal);
    if (idx < 0) return "";
    int colon = line.IndexOf(':', idx + token.Length);
    if (colon < 0) return "";
    int p = colon + 1;
    while (p < line.Length && char.IsWhiteSpace(line[p])) p++;
    if (p >= line.Length) return "";
    if (line[p] == '"') {
      p++;
      StringBuilder sb = new StringBuilder();
      while (p < line.Length) {
        char ch = line[p++];
        if (ch == '\\' && p < line.Length) {
          char esc = line[p++];
          if (esc == 'n') sb.Append('\n');
          else if (esc == 'r') sb.Append('\r');
          else if (esc == 't') sb.Append('\t');
          else sb.Append(esc);
        } else if (ch == '"') {
          break;
        } else {
          sb.Append(ch);
        }
      }
      return sb.ToString();
    }
    int end = p;
    while (end < line.Length && line[end] != ',' && line[end] != '}' && !char.IsWhiteSpace(line[end])) end++;
    return line.Substring(p, end - p);
  }

  private static void ReleaseCom(object obj) {
    if (obj == null) return;
    try {
      if (Marshal.IsComObject(obj)) {
        Marshal.FinalReleaseComObject(obj);
      }
    } catch { }
  }

  private static bool CleanupLocked(string expectedSessionId) {
    if (!string.IsNullOrEmpty(expectedSessionId) && activeSessionId != expectedSessionId) {
      return false;
    }
    activeSessionId = "";
    GattCharacteristic nCh = activeNotifyChar;
    GattCharacteristic wCh = activeWriteChar;
    GattDeviceService svc = activeSvc;
    BluetoothLEDevice dev = activeDev;
    var nHandler = activeNotifyHandler;
    var cHandler = activeConnHandler;

    activeNotifyHandler = null;
    activeConnHandler = null;
    activeWriteChar = null;
    activeNotifyChar = null;
    activeSvc = null;
    activeDev = null;

    if (nCh != null && nHandler != null) {
      try { nCh.ValueChanged -= nHandler; } catch { }
    }
    if (nCh != null) {
      try {
        NtnWinRtScanner.AwaitWinRt(
          nCh.WriteClientCharacteristicConfigurationDescriptorAsync(
            GattClientCharacteristicConfigurationDescriptorValue.None),
          600);
      } catch { }
    }
    if (dev != null && cHandler != null) {
      try { dev.ConnectionStatusChanged -= cHandler; } catch { }
    }
    if (svc != null) {
      try { svc.Dispose(); } catch { }
    }
    ReleaseCom(nCh);
    ReleaseCom(wCh);
    ReleaseCom(svc);
    nCh = null;
    wCh = null;
    svc = null;

    bool stillConnected = false;
    if (dev != null) {
      try { dev.Dispose(); } catch { }
      GC.Collect();
      GC.WaitForPendingFinalizers();
      GC.Collect();
      for (int i = 0; i < 6; i++) {
        try {
          if (dev.ConnectionStatus == BluetoothConnectionStatus.Disconnected) break;
          stillConnected = true;
        } catch {
          stillConnected = false;
          break;
        }
        Thread.Sleep(50);
      }
      ReleaseCom(dev);
      dev = null;
    }
    GC.Collect();
    GC.WaitForPendingFinalizers();
    GC.Collect();
    return stillConnected;
  }

  private static string HandleConnect(string reqId, string macRaw) {
    ulong addr = NtnWinRtScanner.ParseMac(macRaw);
    if (addr == 0) {
      return string.Format("{{\"id\":\"{0}\",\"ok\":false,\"error\":\"无效的蓝牙 MAC 地址: {1}\"}}",
        NtnWinRtScanner.JsonEscape(reqId), NtnWinRtScanner.JsonEscape(macRaw));
    }
    string macFmt = NtnWinRtScanner.FormatMac(addr);

    lock (stateGate) {
      CleanupLocked("");
      BluetoothLEDevice dev = null;
      GattDeviceService svc = null;
      try {
        dev = NtnWinRtScanner.AwaitWinRt(BluetoothLEDevice.FromBluetoothAddressAsync(addr), 8000);
        if (dev == null) {
          throw new Exception("系统未找到目标 BLE 设备 (" + macFmt + ")，请确认终端已上电并处于广播状态");
        }
        GattDeviceServicesResult svcRes = NtnWinRtScanner.AwaitWinRt(
          dev.GetGattServicesForUuidAsync(SVC_RCSP, BluetoothCacheMode.Uncached), 10000);
        if (svcRes.Status != GattCommunicationStatus.Success || svcRes.Services.Count == 0) {
          throw new Exception("连接 BLE 服务 0xAE00 失败 (" + svcRes.Status + ")，请确认蓝牙未被手机或其他程序占用");
        }
        svc = svcRes.Services[0];
        GattCharacteristicsResult chRes = NtnWinRtScanner.AwaitWinRt(
          svc.GetCharacteristicsAsync(BluetoothCacheMode.Uncached), 8000);
        if (chRes.Status != GattCommunicationStatus.Success) {
          throw new Exception("枚举 BLE 0xAE00 特征失败 (" + chRes.Status + ")");
        }
        GattCharacteristic writeCh = null;
        GattCharacteristic notifyCh = null;
        foreach (GattCharacteristic ch in chRes.Characteristics) {
          if (ch.Uuid == CHR_WRITE) writeCh = ch;
          else if (ch.Uuid == CHR_NOTIFY) notifyCh = ch;
        }
        if (writeCh == null || notifyCh == null) {
          throw new Exception("目标设备缺少 0xAE01/0xAE02 RCSP 升级特征");
        }

        string sid = "winrt-ble-" + (++sessionCounter) + "-" + DateTime.UtcNow.Ticks;
        TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs> onVal = (s, e) => {
          try {
            DataReader reader = DataReader.FromBuffer(e.CharacteristicValue);
            byte[] buf = new byte[e.CharacteristicValue.Length];
            reader.ReadBytes(buf);
            EmitLine(string.Format("{{\"event\":\"notify\",\"sessionId\":\"{0}\",\"hex\":\"{1}\"}}",
              NtnWinRtScanner.JsonEscape(sid), BytesToHex(buf)));
          } catch { }
        };
        notifyCh.ValueChanged += onVal;

        GattCommunicationStatus cccdStatus = NtnWinRtScanner.AwaitWinRt(
          notifyCh.WriteClientCharacteristicConfigurationDescriptorAsync(
            GattClientCharacteristicConfigurationDescriptorValue.Notify),
          8000);
        if (cccdStatus != GattCommunicationStatus.Success) {
          notifyCh.ValueChanged -= onVal;
          throw new Exception("订阅 0xAE02 Notify 通知失败 (" + cccdStatus + ")");
        }

        TypedEventHandler<BluetoothLEDevice, object> onConn = (s, e) => {
          try {
            if (s.ConnectionStatus == BluetoothConnectionStatus.Disconnected) {
              bool shouldEmit = false;
              lock (stateGate) {
                if (activeSessionId == sid) {
                  shouldEmit = true;
                  CleanupLocked(sid);
                }
              }
              if (shouldEmit) {
                EmitLine(string.Format("{{\"event\":\"disconnected\",\"sessionId\":\"{0}\"}}",
                  NtnWinRtScanner.JsonEscape(sid)));
              }
            }
          } catch { }
        };
        dev.ConnectionStatusChanged += onConn;

        activeSessionId = sid;
        activeDev = dev;
        activeSvc = svc;
        activeWriteChar = writeCh;
        activeNotifyChar = notifyCh;
        activeNotifyHandler = onVal;
        activeConnHandler = onConn;

        GattCharacteristicProperties props = writeCh.CharacteristicProperties;
        bool canNoResp = (props & GattCharacteristicProperties.WriteWithoutResponse) != 0;
        bool canWithResp = (props & GattCharacteristicProperties.Write) != 0;
        string devName = string.IsNullOrEmpty(dev.Name) ? ("NTN-" + macFmt.Replace(":", "")) : dev.Name;

        return string.Format(
          "{{\"id\":\"{0}\",\"ok\":true,\"sessionId\":\"{1}\",\"mac\":\"{2}\",\"name\":\"{3}\",\"writeWithoutResponse\":{4},\"write\":{5}}}",
          NtnWinRtScanner.JsonEscape(reqId),
          NtnWinRtScanner.JsonEscape(sid),
          NtnWinRtScanner.JsonEscape(macFmt),
          NtnWinRtScanner.JsonEscape(devName),
          canNoResp ? "true" : "false",
          canWithResp ? "true" : "false");
      } catch (Exception ex) {
        if (svc != null) { try { svc.Dispose(); } catch { } }
        if (dev != null) { try { dev.Dispose(); } catch { } }
        return string.Format("{{\"id\":\"{0}\",\"ok\":false,\"error\":\"{1}\"}}",
          NtnWinRtScanner.JsonEscape(reqId), NtnWinRtScanner.JsonEscape(ex.Message));
      }
    }
  }

  private static string HandleWrite(string reqId, string sid, string hex, bool withoutResp) {
    GattCharacteristic writeCh;
    lock (stateGate) {
      if (string.IsNullOrEmpty(activeSessionId) || activeSessionId != sid || activeWriteChar == null) {
        return string.Format("{{\"id\":\"{0}\",\"ok\":false,\"error\":\"BLE GATT 会话未连接或已断开\"}}",
          NtnWinRtScanner.JsonEscape(reqId));
      }
      writeCh = activeWriteChar;
    }
    try {
      byte[] payload = HexToBytes(hex);
      DataWriter writer = new DataWriter();
      writer.WriteBytes(payload);
      IBuffer buf = writer.DetachBuffer();
      GattWriteOption opt = withoutResp ? GattWriteOption.WriteWithoutResponse : GattWriteOption.WriteWithResponse;
      GattCommunicationStatus st = NtnWinRtScanner.AwaitWinRt(writeCh.WriteValueAsync(buf, opt), 8000);
      if (st != GattCommunicationStatus.Success) {
        return string.Format("{{\"id\":\"{0}\",\"ok\":false,\"error\":\"BLE GATT 写入失败 ({1})\"}}",
          NtnWinRtScanner.JsonEscape(reqId), NtnWinRtScanner.JsonEscape(st.ToString()));
      }
      return string.Format("{{\"id\":\"{0}\",\"ok\":true,\"bytes\":{1}}}",
        NtnWinRtScanner.JsonEscape(reqId), payload.Length);
    } catch (Exception ex) {
      return string.Format("{{\"id\":\"{0}\",\"ok\":false,\"error\":\"{1}\"}}",
        NtnWinRtScanner.JsonEscape(reqId), NtnWinRtScanner.JsonEscape(ex.Message));
    }
  }

  private static bool HandleDisconnect(string reqId, string sid, out string replyJson) {
    bool needsProcessRecycle;
    lock (stateGate) {
      needsProcessRecycle = CleanupLocked(sid);
    }
    replyJson = string.Format("{{\"id\":\"{0}\",\"ok\":true}}", NtnWinRtScanner.JsonEscape(reqId));
    return needsProcessRecycle;
  }

  public static void RunStdioLoop() {
    Console.InputEncoding = Encoding.UTF8;
    Console.OutputEncoding = Encoding.UTF8;
    EmitLine("{\"event\":\"ready\",\"supported\":true}");
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      line = line.Trim();
      if (line.Length == 0) continue;
      string reqId = ExtractField(line, "id");
      string cmd = ExtractField(line, "cmd");
      if (cmd == "ping") {
        EmitLine(string.Format("{{\"id\":\"{0}\",\"ok\":true}}", NtnWinRtScanner.JsonEscape(reqId)));
      } else if (cmd == "connect") {
        string mac = ExtractField(line, "mac");
        EmitLine(HandleConnect(reqId, mac));
      } else if (cmd == "write") {
        string sid = ExtractField(line, "sessionId");
        string hex = ExtractField(line, "hex");
        string wr = ExtractField(line, "withoutResponse");
        bool withoutResp = !string.Equals(wr, "false", StringComparison.OrdinalIgnoreCase);
        EmitLine(HandleWrite(reqId, sid, hex, withoutResp));
      } else if (cmd == "disconnect") {
        string sid = ExtractField(line, "sessionId");
        string reply;
        bool recycle = HandleDisconnect(reqId, sid, out reply);
        EmitLine(reply);
        if (recycle) {
          break;
        }
      } else if (cmd == "quit") {
        lock (stateGate) { CleanupLocked(""); }
        EmitLine(string.Format("{{\"id\":\"{0}\",\"ok\":true}}", NtnWinRtScanner.JsonEscape(reqId)));
        break;
      } else {
        EmitLine(string.Format("{{\"id\":\"{0}\",\"ok\":false,\"error\":\"unknown_cmd\"}}",
          NtnWinRtScanner.JsonEscape(reqId)));
      }
    }
    lock (stateGate) { CleanupLocked(""); }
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
    "/r:$storageAsm",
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
    if ($GattWorker) {
      $errObj = @{ event = "ready"; supported = $false; error = "Compile failed: $msg" } | ConvertTo-Json -Compress
    } else {
      $errObj = @{ supported = $false; platform = "win32"; error = "Compile failed: $msg"; devices = @() } | ConvertTo-Json -Compress
    }
    Write-Output $errObj
    exit 0
  }
}

$null = [System.Reflection.Assembly]::LoadFrom($cacheDll)
if ($GattWorker) {
  [NtnWinRtBleGattWorker]::RunStdioLoop()
} else {
  $json = [NtnWinRtScanner]::ScanJson($DurationMs)
  Write-Output $json
}
