import fs from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { getFfmpegCapabilities } from '../media/ffmpeg-resolver.mjs';

const execFileAsync = promisify(execFile);

function toEncodedPowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

/**
 * Enumerates available audio capture devices across platforms:
 * - Windows: WASAPI default render loopback + Per-Process Loopback (Win10 20H1+/Win11) + DirectShow inputs
 * - macOS: FFmpeg avfoundation audio devices
 * - Linux: PulseAudio/PipeWire sources (including *.monitor loopback)
 */
export async function listAudioDevices() {
  const caps = getFfmpegCapabilities();
  const result = {
    platform: process.platform,
    systemLoopbackSupported: false,
    processLoopbackSupported: false,
    recommendedSystemAudioMode: null,
    devices: [],
  };

  if (process.platform === 'win32') {
    result.systemLoopbackSupported = true;
    result.processLoopbackSupported = true;
    result.recommendedSystemAudioMode = 'system';
    result.devices.push(
      {
        id: 'wasapi:default-loopback',
        name: 'Windows Default Speakers (WASAPI System Loopback)',
        kind: 'system_loopback',
        backend: 'wasapi',
      },
      {
        id: 'wasapi:process-loopback',
        name: 'Windows Per-Process Isolated Audio (WASAPI Process Loopback, pass audioMode="process" + audioPid)',
        kind: 'process_loopback',
        backend: 'wasapi-process',
      }
    );

    if (caps.ffmpegPath && caps.devices.dshow) {
      let dshowText = '';
      try {
        const res = await execFileAsync(
          caps.ffmpegPath,
          ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'],
          { timeout: 6000, windowsHide: true }
        );
        dshowText = `${res.stdout || ''}\n${res.stderr || ''}`;
      } catch (err) {
        dshowText = `${err?.stdout || ''}\n${err?.stderr || ''}`;
      }
      const regex = /"([^"]+)"\s+\(audio\)/g;
      let match;
      while ((match = regex.exec(dshowText)) !== null) {
        result.devices.push({
          id: `dshow:${match[1]}`,
          name: match[1],
          kind: 'input_device',
          backend: 'dshow',
        });
      }
    }
    return result;
  }

  if (process.platform === 'darwin') {
    result.recommendedSystemAudioMode = 'dshow';
    if (caps.ffmpegPath && caps.devices.avfoundation) {
      try {
        await execFileAsync(
          caps.ffmpegPath,
          ['-hide_banner', '-list_devices', 'true', '-f', 'avfoundation', '-i', ''],
          { timeout: 6000 }
        );
      } catch (err) {
        const stderr = String(err?.stderr || '');
        let inAudio = false;
        for (const line of stderr.split(/\r?\n/)) {
          if (/AVFoundation audio devices/i.test(line)) {
            inAudio = true;
            continue;
          }
          if (inAudio) {
            const m = line.match(/\[(\d+)\]\s+(.+)$/);
            if (m) {
              const name = m[2].trim();
              const isLoopback = /blackhole|loopback|soundflower|virtual/i.test(name);
              if (isLoopback) result.systemLoopbackSupported = true;
              result.devices.push({
                id: `avfoundation:${m[1]}`,
                index: Number(m[1]),
                name,
                kind: isLoopback ? 'system_loopback' : 'input_device',
                backend: 'avfoundation',
              });
            }
          }
        }
      }
    }
    return result;
  }

  try {
    const { stdout } = await execFileAsync('pactl', ['list', 'short', 'sources'], { timeout: 5000 });
    for (const line of stdout.split(/\r?\n/).filter(Boolean)) {
      const parts = line.split(/\t+/);
      const name = parts[1];
      if (!name) continue;
      const isMonitor = name.endsWith('.monitor');
      if (isMonitor) {
        result.systemLoopbackSupported = true;
        result.recommendedSystemAudioMode = 'system';
      }
      result.devices.push({
        id: `pulse:${name}`,
        name,
        kind: isMonitor ? 'system_loopback' : 'input_device',
        backend: 'pulse',
      });
    }
  } catch {
    // pactl unavailable
  }

  return result;
}

/**
 * Zero-dependency Windows WASAPI Loopback recorder supporting BOTH:
 * 1. System-wide speaker loopback (targetPid == 0)
 * 2. Per-Process Tree isolated loopback (targetPid > 0 via Win10 20H1+/Win11
 *    ActivateAudioInterfaceAsync + VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK)
 *    with automatic graceful fallback to system-wide loopback if unavailable.
 */
const WASAPI_LOOPBACK_CSHARP = `
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class WvWasapiRecorder {
    private const string VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK = "VAD\\\\Process_Loopback";

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumerator {}

    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator {
        int NotImpl1();
        [PreserveSig]
        int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice);
    }

    [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice {
        [PreserveSig]
        int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    }

    [ComVisible(true), Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAudioClient {
        [PreserveSig] int Initialize(int ShareMode, uint StreamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr AudioSessionGuid);
        [PreserveSig] int GetBufferSize(out uint pNumBufferFrames);
        [PreserveSig] int GetStreamLatency(out long phnsLatency);
        [PreserveSig] int GetCurrentPadding(out uint pNumPaddingFrames);
        [PreserveSig] int IsFormatSupported(int ShareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
        [PreserveSig] int GetMixFormat(out IntPtr ppDeviceFormat);
        [PreserveSig] int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr eventHandle);
        [PreserveSig] int GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
    }

    [ComVisible(true), Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAudioCaptureClient {
        [PreserveSig] int GetBuffer(out IntPtr ppData, out uint pNumFramesToRead, out uint pdwFlags, out ulong pu64DevicePosition, out ulong pu64QPCPosition);
        [PreserveSig] int ReleaseBuffer(uint NumFramesRead);
        [PreserveSig] int GetNextPacketSize(out uint pNumFramesInNextPacket);
    }

    [ComVisible(true), Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IActivateAudioInterfaceAsyncOperation {
        [PreserveSig] int GetActivateResult(out int activateResult, [MarshalAs(UnmanagedType.IUnknown)] out object activatedInterface);
    }

    [ComVisible(true), Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IActivateAudioInterfaceCompletionHandler {
        [PreserveSig] int ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation);
    }

    [ComVisible(true), Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAgileObject {}

    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    public sealed class ActivationHandler : IActivateAudioInterfaceCompletionHandler, IAgileObject {
        public ManualResetEventSlim Done = new ManualResetEventSlim(false);
        public int ActivateHr = -1;
        public object ActivatedObject = null;

        public int ActivateCompleted(IActivateAudioInterfaceAsyncOperation op) {
            try {
                op.GetActivateResult(out ActivateHr, out ActivatedObject);
            } catch (Exception ex) {
                ActivateHr = Marshal.GetHRForException(ex);
            } finally {
                Done.Set();
            }
            return 0;
        }
    }

    [DllImport("mmdevapi.dll", ExactSpelling = true, PreserveSig = true)]
    private static extern int ActivateAudioInterfaceAsync(
        [MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath,
        [In] ref Guid riid,
        IntPtr activationParams,
        IActivateAudioInterfaceCompletionHandler completionHandler,
        out IActivateAudioInterfaceAsyncOperation activationOperation
    );

    [StructLayout(LayoutKind.Sequential)]
    private struct WAVEFORMATEX {
        public ushort wFormatTag;
        public ushort nChannels;
        public uint nSamplesPerSec;
        public uint nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
        public uint TargetProcessId;
        public uint ProcessLoopbackMode; // 0 = INCLUDE_TARGET_PROCESS_TREE
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct AUDIOCLIENT_ACTIVATION_PARAMS {
        public uint ActivationType; // 1 = PROCESS_LOOPBACK
        public AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS ProcessLoopbackParams;
    }

    [StructLayout(LayoutKind.Explicit, Size = 24)]
    private struct PROPVARIANT_BLOB {
        [FieldOffset(0)] public ushort vt;       // 65 = VT_BLOB
        [FieldOffset(8)] public uint cbSize;
        [FieldOffset(16)] public IntPtr pBlobData;
    }

    private const int AUDCLNT_SHAREMODE_SHARED = 0;
    private const uint AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
    private const uint AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM = 0x80000000;
    private const uint AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY = 0x08000000;
    private const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x2;

    private static IAudioClient TryCreateProcessLoopbackClient(int targetPid, out string failReason) {
        failReason = null;
        IntPtr actParamsPtr = IntPtr.Zero;
        IntPtr propVarPtr = IntPtr.Zero;
        try {
            var actParams = new AUDIOCLIENT_ACTIVATION_PARAMS {
                ActivationType = 1,
                ProcessLoopbackParams = new AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                    TargetProcessId = (uint)targetPid,
                    ProcessLoopbackMode = 0 // INCLUDE_TARGET_PROCESS_TREE
                }
            };
            int actSize = Marshal.SizeOf(typeof(AUDIOCLIENT_ACTIVATION_PARAMS));
            actParamsPtr = Marshal.AllocCoTaskMem(actSize);
            Marshal.StructureToPtr(actParams, actParamsPtr, false);

            var pv = new PROPVARIANT_BLOB {
                vt = 65, // VT_BLOB
                cbSize = (uint)actSize,
                pBlobData = actParamsPtr
            };
            propVarPtr = Marshal.AllocCoTaskMem(24);
            Marshal.StructureToPtr(pv, propVarPtr, false);

            Guid iidAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
            var handler = new ActivationHandler();
            IActivateAudioInterfaceAsyncOperation op;
            int hr = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, ref iidAudioClient, propVarPtr, handler, out op);
            if (hr != 0) {
                failReason = "ActivateAudioInterfaceAsync HR=0x" + hr.ToString("X");
                return null;
            }
            if (!handler.Done.Wait(4000)) {
                failReason = "ActivateAudioInterfaceAsync timed out";
                return null;
            }
            if (handler.ActivateHr != 0 || handler.ActivatedObject == null) {
                failReason = "Process loopback activate result HR=0x" + handler.ActivateHr.ToString("X");
                return null;
            }
            return (IAudioClient)handler.ActivatedObject;
        } catch (Exception ex) {
            failReason = ex.Message;
            return null;
        } finally {
            if (propVarPtr != IntPtr.Zero) Marshal.FreeCoTaskMem(propVarPtr);
            if (actParamsPtr != IntPtr.Zero) Marshal.FreeCoTaskMem(actParamsPtr);
        }
    }

    public static void RecordLoopback(string outputWavPath, string stopFlagPath, int maxDurationSec, int targetPid) {
        Exception workerErr = null;
        var mtaThread = new Thread(() => {
            try {
                RecordLoopbackMta(outputWavPath, stopFlagPath, maxDurationSec, targetPid);
            } catch (Exception ex) {
                workerErr = ex;
            }
        });
        mtaThread.SetApartmentState(ApartmentState.MTA);
        mtaThread.Start();
        mtaThread.Join();
        if (workerErr != null) {
            throw workerErr;
        }
    }

    private static void RecordLoopbackMta(string outputWavPath, string stopFlagPath, int maxDurationSec, int targetPid) {
        IAudioClient audioClient = null;
        IntPtr fmtPtr = IntPtr.Zero;
        bool freeFmtCoTask = false;
        int channels = 2;
        int sampleRate = 48000;
        int bitsPerSample = 16;
        bool isFloat = false;
        string actualMode = "system";
        string fallbackNote = "";

        if (targetPid > 0) {
            string reason;
            IAudioClient procClient = TryCreateProcessLoopbackClient(targetPid, out reason);

            if (procClient != null) {
                var pcmFmt = new WAVEFORMATEX {
                    wFormatTag = 1, // WAVE_FORMAT_PCM
                    nChannels = 2,
                    nSamplesPerSec = 48000,
                    wBitsPerSample = 16,
                    nBlockAlign = 4,
                    nAvgBytesPerSec = 192000,
                    cbSize = 0
                };
                fmtPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(WAVEFORMATEX)));
                Marshal.StructureToPtr(pcmFmt, fmtPtr, false);
                int hrInit = procClient.Initialize(
                    AUDCLNT_SHAREMODE_SHARED,
                    AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                    10000000,
                    0,
                    fmtPtr,
                    IntPtr.Zero
                );
                if (hrInit == 0) {
                    audioClient = procClient;
                    actualMode = "process:" + targetPid;
                } else {
                    Marshal.FreeHGlobal(fmtPtr);
                    fmtPtr = IntPtr.Zero;
                    fallbackNote = "ProcessLoopback Initialize HR=0x" + hrInit.ToString("X") + "; fell back to system loopback";
                }
            } else {
                fallbackNote = (reason ?? "ProcessLoopback unavailable") + "; fell back to system loopback";
            }
        }

        if (audioClient == null) {
            var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
            IMMDevice device;
            int hr = enumerator.GetDefaultAudioEndpoint(0 /* eRender */, 0 /* eConsole */, out device);
            if (hr != 0 || device == null) {
                throw new Exception("No default Windows audio output endpoint found (HR=0x" + hr.ToString("X") + ").");
            }
            Guid iidAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
            object clientObj;
            hr = device.Activate(ref iidAudioClient, 23, IntPtr.Zero, out clientObj);
            if (hr != 0) throw new Exception("IMMDevice.Activate(IAudioClient) failed HR=0x" + hr.ToString("X"));
            audioClient = (IAudioClient)clientObj;

            hr = audioClient.GetMixFormat(out fmtPtr);
            if (hr != 0) throw new Exception("GetMixFormat failed HR=0x" + hr.ToString("X"));
            freeFmtCoTask = true;

            var fmt = (WAVEFORMATEX)Marshal.PtrToStructure(fmtPtr, typeof(WAVEFORMATEX));
            channels = fmt.nChannels;
            sampleRate = (int)fmt.nSamplesPerSec;
            bitsPerSample = fmt.wBitsPerSample;
            isFloat = (fmt.wFormatTag == 3) || (fmt.wFormatTag == 0xFFFE && bitsPerSample == 32);

            hr = audioClient.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, 10000000, 0, fmtPtr, IntPtr.Zero);
            if (hr != 0) throw new Exception("IAudioClient.Initialize(LOOPBACK) failed HR=0x" + hr.ToString("X"));
        }

        Guid iidCapture = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
        object capObj;
        int hrSvc = audioClient.GetService(ref iidCapture, out capObj);
        if (hrSvc != 0) throw new Exception("GetService(IAudioCaptureClient) failed HR=0x" + hrSvc.ToString("X"));
        var captureClient = (IAudioCaptureClient)capObj;

        long dataBytesWritten = 0;
        long totalFramesWritten = 0;

        using (var fs = new FileStream(outputWavPath, FileMode.Create, FileAccess.Write, FileShare.Read))
        using (var bw = new BinaryWriter(fs)) {
            WriteWavHeader(bw, sampleRate, channels, 0);

            int hrStart = audioClient.Start();
            if (hrStart != 0) throw new Exception("IAudioClient.Start failed HR=0x" + hrStart.ToString("X"));

            long startEpochMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            Console.WriteLine("READY " + startEpochMs + " " + sampleRate + " " + channels + " " + actualMode + " " + fallbackNote);
            Console.Out.Flush();

            var sw = Stopwatch.StartNew();
            byte[] rawBuf = new byte[65536];
            byte[] pcm16Buf = new byte[65536];

            while (sw.Elapsed.TotalSeconds < maxDurationSec) {
                if (File.Exists(stopFlagPath)) break;

                uint packetFrames = 0;
                int hrPkt = captureClient.GetNextPacketSize(out packetFrames);
                if (hrPkt != 0) break;

                if (packetFrames == 0) {
                    long expectedFrames = (long)(sw.Elapsed.TotalSeconds * sampleRate);
                    long missingFrames = expectedFrames - totalFramesWritten;
                    if (missingFrames >= sampleRate / 50) {
                        int padBytes = (int)Math.Min(missingFrames, sampleRate / 10) * channels * 2;
                        if (pcm16Buf.Length < padBytes) pcm16Buf = new byte[padBytes];
                        Array.Clear(pcm16Buf, 0, padBytes);
                        bw.Write(pcm16Buf, 0, padBytes);
                        dataBytesWritten += padBytes;
                        totalFramesWritten += padBytes / (channels * 2);
                    }
                    Thread.Sleep(10);
                    continue;
                }

                while (packetFrames > 0) {
                    IntPtr dataPtr;
                    uint numFrames;
                    uint flags;
                    ulong devPos, qpcPos;
                    int hrBuf = captureClient.GetBuffer(out dataPtr, out numFrames, out flags, out devPos, out qpcPos);
                    if (hrBuf != 0) break;

                    int outBytes = (int)numFrames * channels * 2;
                    if (pcm16Buf.Length < outBytes) pcm16Buf = new byte[outBytes];

                    if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || dataPtr == IntPtr.Zero) {
                        Array.Clear(pcm16Buf, 0, outBytes);
                    } else if (isFloat && bitsPerSample == 32) {
                        int sampleCount = (int)numFrames * channels;
                        int inBytes = sampleCount * 4;
                        if (rawBuf.Length < inBytes) rawBuf = new byte[inBytes];
                        Marshal.Copy(dataPtr, rawBuf, 0, inBytes);
                        for (int i = 0; i < sampleCount; i++) {
                            float f = BitConverter.ToSingle(rawBuf, i * 4);
                            if (f > 1.0f) f = 1.0f;
                            else if (f < -1.0f) f = -1.0f;
                            short s = (short)(f * 32767.0f);
                            pcm16Buf[i * 2] = (byte)(s & 0xFF);
                            pcm16Buf[i * 2 + 1] = (byte)((s >> 8) & 0xFF);
                        }
                    } else if (bitsPerSample == 16) {
                        Marshal.Copy(dataPtr, pcm16Buf, 0, outBytes);
                    } else {
                        Array.Clear(pcm16Buf, 0, outBytes);
                    }

                    bw.Write(pcm16Buf, 0, outBytes);
                    dataBytesWritten += outBytes;
                    totalFramesWritten += numFrames;

                    captureClient.ReleaseBuffer(numFrames);
                    hrPkt = captureClient.GetNextPacketSize(out packetFrames);
                    if (hrPkt != 0) break;
                }
            }

            audioClient.Stop();
            if (fmtPtr != IntPtr.Zero) {
                if (freeFmtCoTask) Marshal.FreeCoTaskMem(fmtPtr);
                else Marshal.FreeHGlobal(fmtPtr);
            }

            fs.Seek(0, SeekOrigin.Begin);
            WriteWavHeader(bw, sampleRate, channels, (uint)Math.Min(uint.MaxValue - 36, dataBytesWritten));
            bw.Flush();
        }
    }

    private static void WriteWavHeader(BinaryWriter bw, int sampleRate, int channels, uint dataSize) {
        bw.Write(new char[] { 'R', 'I', 'F', 'F' });
        bw.Write(36 + dataSize);
        bw.Write(new char[] { 'W', 'A', 'V', 'E' });
        bw.Write(new char[] { 'f', 'm', 't', ' ' });
        bw.Write(16);
        bw.Write((ushort)1);
        bw.Write((ushort)channels);
        bw.Write(sampleRate);
        bw.Write(sampleRate * channels * 2);
        bw.Write((ushort)(channels * 2));
        bw.Write((ushort)16);
        bw.Write(new char[] { 'd', 'a', 't', 'a' });
        bw.Write(dataSize);
    }
}
`;

export async function startWindowsWasapiLoopback({
  outputWavPath,
  maxDurationSec = 120,
  targetPid = 0,
}) {
  if (process.platform !== 'win32') {
    throw new Error('WASAPI loopback is only available on Windows.');
  }

  const stopFlagPath = `${outputWavPath}.stop`;
  if (fs.existsSync(stopFlagPath)) {
    fs.rmSync(stopFlagPath, { force: true });
  }

  const pidNum = Math.max(0, Math.round(Number(targetPid || 0)));
  const psFilePath = `${outputWavPath}.ps1`;
  const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
${WASAPI_LOOPBACK_CSHARP}
"@
[WvWasapiRecorder]::RecordLoopback('${outputWavPath.replace(/'/g, "''")}', '${stopFlagPath.replace(/'/g, "''")}', ${Math.max(3, Math.round(maxDurationSec))}, ${pidNum})
`;
  fs.writeFileSync(psFilePath, `\uFEFF${psScript}`, 'utf8');

  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psFilePath],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );

  const stderrChunks = [];
  child.stderr.on('data', (buf) => {
    stderrChunks.push(buf.toString('utf8'));
    if (stderrChunks.length > 20) stderrChunks.shift();
  });

  const readyInfo = await new Promise((resolve, reject) => {
    let settled = false;
    let outBuf = '';
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(
          new Error(
            `WASAPI loopback failed to start within 9s. stderr: ${stderrChunks.join('').slice(-600)}`
          )
        );
      }
    }, 9000);

    child.stdout.on('data', (buf) => {
      outBuf += buf.toString('utf8');
      const m = outBuf.match(/READY\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)(.*)/);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({
          startedEpochMs: Number(m[1]),
          sampleRate: Number(m[2]),
          channels: Number(m[3]),
          actualMode: m[4],
          fallbackNote: m[5]?.trim() || '',
        });
      }
    });

    child.once('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(
          new Error(
            `WASAPI loopback exited before ready (code ${code}): ${stderrChunks.join('').slice(-800)}`
          )
        );
      }
    });
  });

  return {
    outputWavPath,
    stopFlagPath,
    child,
    startedEpochMs: readyInfo.startedEpochMs,
    sampleRate: readyInfo.sampleRate,
    channels: readyInfo.channels,
    actualMode: readyInfo.actualMode,
    fallbackNote: readyInfo.fallbackNote,
    stop: async () => {
      try {
        fs.writeFileSync(stopFlagPath, 'stop', 'utf8');
      } catch {}
      if (child.exitCode === null && !child.killed) {
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            try {
              child.kill('SIGKILL');
            } catch {}
            resolve();
          }, 4000);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      fs.rmSync(stopFlagPath, { force: true });
      fs.rmSync(psFilePath, { force: true });
      return fs.existsSync(outputWavPath) && fs.statSync(outputWavPath).size > 44
        ? outputWavPath
        : null;
    },
  };
}
