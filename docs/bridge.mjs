import { SERVICE, CONTROL, NOTIFY, profileOf, readStatus, shortId, statusRequest } from './mxw01.mjs'

const methods = ['state', 'scan', 'stopScan', 'requestDevice', 'connect', 'disconnect',
  'startNotifications', 'stopNotifications', 'write']
const isFunction = value => typeof value === 'function'

/** @param {AuraBridge | undefined} aura */
export function inspect(aura) {
  const bt = aura?.bluetooth
  const support = Object.fromEntries(methods.map(name => [name, isFunction(bt?.[name])]))
  const scan = support.scan && support.stopScan
  return {
    aura: !!aura, bluetooth: !!bt, events: isFunction(aura?.on) ? 'Aura.on' : 'window',
    support, scan,
    ready: (scan || support.requestDevice) && support.connect && support.disconnect &&
      support.startNotifications && support.write,
  }
}

class Fault extends Error {
  constructor(code) { super(code); this.code = code }
}

// Messages from iOS can include device IDs. Only these fixed codes leave this layer.
function reason(error) {
  if (error instanceof Fault) return error.code
  const text = String(error?.name || '') + ' ' + String(error?.message || error || '')
  if (/notallowed|securityerror|authori[sz]|denied|permission|forbidden|отказ|запрещ|доступ/i.test(text)) return 'denied'
  if (/powered.?off|turned.?off|disabled|выключ/i.test(text)) return 'off'
  if (/notfound|no matching|not found|не найден/i.test(text)) return 'empty'
  if (/cancel|abort|отмен/i.test(text)) return 'cancelled'
  if (/time.?out|timed out|истек/i.test(text)) return 'timeout'
  if (/disconnect|lost|networkerror|разрыв/i.test(text)) return 'lost'
  if (/unsupported|notsupported|not available/i.test(text)) return 'unsupported'
  return 'failure'
}

function listen(aura, name, fn) {
  const event = 'bluetooth.' + name
  if (isFunction(aura.on)) {
    const off = aura.on(event, fn)
    return isFunction(off) ? off : () => aura.off?.(event, fn)
  }
  const callback = e => fn(e.detail)
  window.addEventListener('aura:' + event, callback)
  return () => window.removeEventListener('aura:' + event, callback)
}

function cleanUp(action) {
  try { return Promise.resolve(action()).catch(() => {}) }
  catch { return Promise.resolve() }
}

export function isPrinter(name) {
  return /^MXW01/i.test(name || '')
}

// A probe is single-use. There is no background polling or automatic reconnection.
export class Probe {
  /** @param {AuraBridge} aura
   *  @param {(step: string, data?: object) => void} emit */
  constructor(aura, emit) {
    this.aura = aura
    this.bt = aura.bluetooth
    this.emit = emit
    this.scan = inspect(aura).scan
    this.off = []
    this.devices = new Map()
    this.stopped = false
    this.end = new Promise(resolve => { this.interrupt = resolve })
  }

  cancel(code = 'cancelled') {
    if (this.stopped) return
    this.stopped = true
    this.interrupt(new Fault(code))
    this.release()
  }

  async wait(work, timeout, code = 'timeout') {
    let timer
    try {
      const result = await Promise.race([
        work, this.end,
        new Promise(resolve => { timer = setTimeout(() => resolve(new Fault(code)), timeout) }),
      ])
      if (result instanceof Fault) throw result
      if (this.stopped) throw await this.end
      return result
    } finally { clearTimeout(timer) }
  }

  stopScan() {
    if (!this.scanning) return
    this.scanning = false
    return cleanUp(() => this.bt.stopScan())
  }

  release() {
    clearTimeout(this.searchTimer)
    this.stopScan()
    this.devices.clear()
    this.choose = null
    for (const off of this.off.splice(0)) cleanUp(off)
    if (this.id) {
      if (this.subscribed) cleanUp(() => this.bt.stopNotifications?.(this.id, SERVICE, NOTIFY))
      cleanUp(() => this.bt.disconnect(this.id))
    }
  }

  async search() {
    this.emit('search')
    if (!this.scan) {
      const found = await this.wait(this.bt.requestDevice({ namePrefix: 'MXW01', timeout: 15 }), 18000, 'empty')
      if (!found?.id || !isPrinter(found.name)) throw new Fault('empty')
      this.emit('found', { count: 1, match: true })
      return found
    }

    // Some MXW01 versions do not advertise AE30. Only inspect the GATT profile
    // of the device explicitly chosen on the page.
    const chosen = new Promise(resolve => { this.choose = resolve })
    this.off.push(listen(this.aura, 'discovered', item => {
      if (!this.scanning || !item?.id || this.stopped) return
      const previous = this.devices.get(item.id)
      const name = typeof item.name === 'string' ? item.name.trim().slice(0, 60) : ''
      if (previous && (!name || name === previous.name)) return
      if (!previous && this.devices.size >= 50 && !isPrinter(name)) return
      const index = previous?.index ?? this.devices.size
      const device = { id: item.id, name, index }
      this.devices.set(item.id, device)
      this.emit('found', {
        name, index, match: isPrinter(name), count: this.devices.size,
        select: () => { if (!this.stopped) this.choose?.(device) },
      })
    }))
    this.scanning = true
    const scanStart = Promise.resolve(this.bt.scan({}))
    scanStart.then(() => {
      if (this.stopped) cleanUp(() => this.bt.stopScan())
    }, () => {})
    await this.wait(scanStart, 25000)
    this.searchTimer = setTimeout(() => {
      this.stopScan()
      if (this.devices.size === 0) this.cancel('empty')
      else this.emit('choose')
    }, 14000)
    const device = await this.wait(chosen, 90000, 'expired')
    this.choose = null
    clearTimeout(this.searchTimer)
    await this.wait(this.stopScan(), 3000)
    return device
  }

  async query(device) {
    const id = this.id = device.id
    this.emit('connect')
    this.off.push(listen(this.aura, 'disconnected', d => {
      if (d?.id === id) this.cancel('lost')
    }))
    const connecting = Promise.resolve(this.bt.connect(id, { timeout: 10 }))
    connecting.then(() => {
      if (this.stopped) cleanUp(() => this.bt.disconnect(id))
    }, () => {})
    const info = await this.wait(connecting, 12500)
    const profile = profileOf(info)
    this.emit('profile', profile)
    if ((info?.id && info.id !== id) || !profile.compatible) throw new Fault('profile')

    let accept
    const reply = new Promise(resolve => { accept = resolve })
    let requested = false
    this.off.push(listen(this.aura, 'notification', d => {
      if (this.stopped || !requested || d?.id !== id || shortId(d.characteristic) !== NOTIFY) return
      if (d.service && shortId(d.service) !== SERVICE) return
      const status = readStatus(d.value)
      if (status) accept(status)
      else this.emit('ignored')
    }))
    this.emit('subscribe')
    await this.wait(this.bt.startNotifications(id, SERVICE, NOTIFY), 7000)
    this.subscribed = true
    this.emit('request')
    requested = true
    const options = { withoutResponse: !profile.withResponse }
    await this.wait(this.bt.write(id, SERVICE, CONTROL, statusRequest(), options), 7000)
    this.emit('reply')
    const status = await this.wait(reply, 8000, 'silent')
    if (status.error) throw new Fault(status.error)
    return status
  }

  async run() {
    try {
      const onState = status => {
        if (this.stopped) return
        const state = status?.state ?? status
        if (state === 'poweredOff') this.cancel('off')
        if (state === 'unauthorized') this.cancel('denied')
        if (state === 'unsupported') this.cancel('unsupported')
      }
      this.off.push(listen(this.aura, 'state', onState))
      if (isFunction(this.bt.state)) {
        const state = await this.wait(this.bt.state(), 22000)
        onState(state)
        if (this.stopped) throw await this.end
      }
      const device = await this.search()
      if (this.stopped) throw await this.end
      return await this.query(device)
    } catch (error) {
      return { error: reason(error) }
    } finally {
      if (!this.stopped) {
        this.stopped = true
        this.release()
      }
    }
  }
}
