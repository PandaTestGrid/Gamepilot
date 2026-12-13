/**
 * Android 无线调试（adb over Wi-Fi）：mDNS 发现 / 配对 / 连接 / USB 转 TCP。
 *
 * 引擎把 `adb mdns services` 的结果按服务类型分好：`_adb-tls-connect._tcp` 可直接连，
 * `_adb-tls-pairing._tcp` 需要先输入手机上的 6 位配对码（Android 11+ 无线调试）。
 */
import { rpc } from './transport';

export interface WirelessService {
  readonly name: string;
  readonly service: string;
  /** `IP:端口`（配对服务给的是配对端口，不能直接连） */
  readonly address: string;
  readonly pairing: boolean;
  readonly connect: boolean;
}

export interface WirelessScanResult {
  readonly services: readonly WirelessService[];
  /** adb 太旧（< 31）时为 false：`adb mdns services` 不可用，只能手动输地址 */
  readonly supported: boolean;
  readonly error: string | null;
}

export interface WirelessResult {
  readonly ok: boolean;
  /** 实际使用的 `host:端口`；USB 转无线失败且没读到 IP 时为 null */
  readonly address: string | null;
  readonly message: string;
}

export function scanWirelessServices(): Promise<WirelessScanResult> {
  return rpc<WirelessScanResult>('device.wireless.scan', {});
}

export function connectWirelessDevice(address: string): Promise<WirelessResult> {
  return rpc<WirelessResult>('device.wireless.connect', { address });
}

export function pairWirelessDevice(address: string, code: string): Promise<WirelessResult> {
  return rpc<WirelessResult>('device.wireless.pair', { address, code });
}

/** 把一台 USB 设备切到 TCP 模式并连上它的 Wi-Fi 地址；成功后可以拔 USB。 */
export function enableWireless(serial: string, port = 5555): Promise<WirelessResult> {
  return rpc<WirelessResult>('device.wireless.enable', { serial, port });
}
