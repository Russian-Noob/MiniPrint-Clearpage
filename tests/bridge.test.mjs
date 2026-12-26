import test from 'node:test'
import assert from 'node:assert/strict'
import { Probe, inspect } from '../docs/bridge.mjs'

const device = { id: 'TEST-ID', name: 'MXW01' }
const service = { uuid: 'ae30', characteristics: ['AE01','AE02','AE03'].map(uuid => ({ uuid })) }
const connected = { ...device, services: [service] }
const reply = [34, 33, 161, 1, 8, 0, 0, 0, 0, 88, 21, 0, 0, 0]
const note = { id: device.id, service: 'AE30', characteristic: 'ae02', value: reply }

function fixture() {
  const handlers = new Map(), writes = [], calls = []
  const notify = (type, data) => handlers.get('bluetooth.' + type)?.(data)
  const bt = {
    state: async () => 'poweredOn',
    scan() { notify('discovered', device) },
    stopScan() { calls.push('stop') },
    connect() { calls.push('connect'); return connected },
    startNotifications() { calls.push('subscribe') },
    stopNotifications() { calls.push('unsubscribe') },
    write(...args) { calls.push('write'); writes.push(args); notify('notification', note) },
    disconnect() { calls.push('disconnect') },
  }
  const aura = { bluetooth: bt, on(key, cb) { handlers.set(key, cb); return () => handlers.delete(key) } }
  const probe = new Probe(aura, (step, data) => { if (step === 'found') data.select?.() })
  return { bt, probe, writes, calls, handlers, notify, aura }
}

test('Incomplete bridges cannot start a scan', () => {
  const { aura, bt } = fixture()
  assert.equal(!!inspect().ready, false)
  assert.equal(inspect(aura).ready, true)
  delete bt.stopScan
  assert.equal(inspect(aura).ready, false)
  bt.requestDevice = async () => device
  assert.equal(inspect(aura).ready, true)
  delete bt.write
  assert.equal(inspect(aura).ready, false)
})
test('Receive immediate reply, single write, then release all resources', async () => {
  const { probe, writes, calls, handlers } = fixture()
  assert.deepEqual(await probe.run(), { battery: 88, state: 'ok' })
  assert.deepEqual(calls, ['stop', 'connect', 'subscribe', 'write', 'unsubscribe', 'disconnect'])
  const [id, serviceId, char, data, options] = writes[0]
  assert.deepEqual([id, serviceId, char], [device.id, 'AE30', 'AE01'])
  assert.deepEqual(Array.from(data), [34, 33, 161, 0, 1, 0, 0, 0, 255])
  assert.equal(options.withoutResponse, true)
  assert.equal(handlers.size, 0)
})
test('No scan method uses a filtered requestDevice', async () => {
  const { bt, probe } = fixture()
  delete bt.scan
  bt.requestDevice = opts => { assert.equal(opts.namePrefix, 'MXW01'); return device }
  assert.equal((await new Probe(probe.aura, () => {}).run()).battery, 88)
})
test('Refuse an unrelated profile or missing print channel before writing', async () => {
  const { bt, probe, writes } = fixture()
  bt.connect = () => ({ ...connected, services: [{ ...service, characteristics: service.characteristics.slice(0, 2) }] })
  assert.deepEqual(await probe.run(), { error: 'profile' })
  assert.equal(writes.length, 0)
})
test('No response from a different device, service or channel is accepted', async () => {
  const { probe, bt, notify } = fixture()
  bt.write = () => {
    for (const change of [{ id: 'other' }, { characteristic: 'AE01' }, { service: 'ABCD' }, { value: [1] }]) {
      notify('notification', { ...note, ...change })
    }
    notify('notification', { ...note, value: reply.with(9, 15) })
  }
  assert.equal((await probe.run()).battery, 15)
})
test('Cancellation between connect and subscription never writes, even on a late connection', async () => {
  const { probe, bt, writes, handlers, calls } = fixture()
  let done
  bt.connect = () => new Promise(resolve => { done = resolve; queueMicrotask(() => probe.cancel('hidden')) })
  assert.deepEqual(await probe.run(), { error: 'hidden' })
  done(connected)
  await Promise.resolve()
  assert.equal(writes.length, 0)
  assert.equal(handlers.size, 0)
  assert.ok(calls.includes('disconnect'))
})
test('Lost connection cannot resume or retry', async () => {
  const { probe, bt, notify, handlers } = fixture()
  let attempts = 0
  bt.write = () => { attempts++; notify('disconnected', device) }
  assert.deepEqual(await probe.run(), { error: 'lost' })
  notify('notification', note)
  assert.equal(attempts, 1)
  assert.equal(handlers.size, 0)
})
test('Permission and connection failures are mapped to fixed codes', async () => {
  for (const [state, expected] of [['poweredOff','off'], ['unauthorized','denied'], ['unsupported','unsupported'], ['poweredOn','failure']]) {
    const { bt, probe, writes, handlers } = fixture()
    bt.state = () => state
    bt.scan = () => { throw Error('test-device-id must never be shown') }
    assert.deepEqual(await probe.run(), { error: expected })
    assert.equal(writes.length, 0)
    assert.equal(handlers.size, 0)
  }
})
