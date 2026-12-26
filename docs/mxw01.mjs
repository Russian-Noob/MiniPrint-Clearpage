// MXW01 status only. The data characteristic is inspected but never written to.
export const SERVICE = 'AE30'
export const CONTROL = 'AE01'
export const NOTIFY = 'AE02'
export const DATA = 'AE03'

export function statusRequest() {
  return Uint8Array.of(0x22, 0x21, 0xa1, 0, 1, 0, 0, 0, 0xff)
}

export function shortId(value) {
  return String(value || '').toUpperCase()
    .replace(/^0000([0-9A-F]{4})-0000-1000-8000-00805F9B34FB$/, '$1')
    .replace(/^0X/, '')
}

export function profileOf(info) {
  const services = Array.isArray(info?.services) ? info.services : []
  const service = services.find(item => shortId(item?.uuid) === SERVICE)
  const chars = Array.isArray(service?.characteristics) ? service.characteristics : []
  const find = id => chars.find(item => shortId(item?.uuid) === id)
  const cmd = find(CONTROL)
  const rx = find(NOTIFY)
  const data = find(DATA)
  const checks = { service: !!service, cmd: !!cmd, rx: !!rx, data: !!data }
  const flags = Array.isArray(cmd?.properties) ? cmd.properties : []
  const withResponse = !flags.includes('writeWithoutResponse') && flags.includes('write')
  return { ...checks, withResponse, compatible: !!(cmd && rx && data) }
}

function bytes(value) {
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (Array.isArray(value)) return Uint8Array.from(value)
  return new Uint8Array()
}

function crc8(payload) {
  let crc = 0
  for (const byte of payload) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) {
      crc = ((crc << 1) ^ (crc & 128 ? 7 : 0)) & 255
    }
  }
  return crc
}

// Firmware variants can omit the two-byte trailer or replace it with zeroes.
export function readStatus(value) {
  const b = bytes(value)
  if (b.length < 6 || b[0] !== 0x22 || b[1] !== 0x21) return null
  const end = 6 + b[4] + 256 * b[5]
  const extra = b.length - end
  if (extra < 0 || extra > 2) return null
  if (extra === 1 && b[end] !== 0 && b[end] !== 255) return null
  if (extra === 2 && (b[end] || b[end + 1])) {
    if (b[end + 1] !== 255 || b[end] !== crc8(b.subarray(6, end))) return null
  }
  if (b[2] === 0xb3) return { error: 'authorization' }
  if (b[2] !== 0xa1 || end < 13) return null

  let state = 'ok'
  if (b[12]) {
    const errors = { 1: 'paper', 9: 'paper', 4: 'hot', 8: 'low' }
    state = (end >= 14 && errors[b[13]]) || 'printer'
  } else if (b[10] >= 50) state = 'hot'
  else if (b[6]) state = 'busy'
  return { battery: b[9] <= 100 ? b[9] : null, state }
}
