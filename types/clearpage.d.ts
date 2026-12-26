// Optional interfaces injected into the page by an iOS host.
type BridgeDevice = { id: string; name?: string }
type BridgeProfile = BridgeDevice & {
  services?: Array<{
    uuid: string
    characteristics: Array<{ uuid: string; properties?: string[] }>
  }>
}
interface BluetoothBridge {
  state?(): Promise<string>
  scan?(filter: { namePrefix?: string }): Promise<void>
  stopScan?(): Promise<void>
  requestDevice?(filter: { namePrefix: string; timeout: number }): Promise<BridgeDevice>
  connect(id: string, options: { timeout: number }): Promise<BridgeProfile>
  disconnect(id: string): Promise<void>
  startNotifications(id: string, service: string, characteristic: string): Promise<void>
  stopNotifications?(id: string, service: string, characteristic: string): Promise<void>
  write(id: string, service: string, characteristic: string, bytes: Uint8Array,
    options: { withoutResponse: boolean }): Promise<void>
}
interface AuraBridge {
  __mock?: boolean
  capabilities?(): Promise<{ appClip?: boolean; bluetooth?: boolean }>
  bluetooth?: BluetoothBridge
  on?(name: string, handler: (data: unknown) => void): void | (() => void)
  off?(name: string, handler: (data: unknown) => void): void
}
interface Window { Aura?: AuraBridge }
interface Navigator { bluetooth?: { requestDevice?: unknown } }
