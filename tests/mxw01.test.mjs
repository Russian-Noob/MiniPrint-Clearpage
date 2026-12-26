import test from 'node:test'
import assert from 'node:assert/strict'
import { profileOf, readStatus, shortId, statusRequest } from '../docs/mxw01.mjs'

const full = id => '0000' + id + '-0000-1000-8000-00805f9b34fb'
const ok = [34, 33, 161, 1, 8, 0, 0, 0, 0, 73, 28, 0, 0, 0]
const expected = { battery: 73, state: 'ok' }

test('The only query is the nine-byte A1 status command', () => {
  assert.equal(Buffer.from(statusRequest()).toString('hex'), '2221a10001000000ff')
})
test('Short and full UUIDs, AE03 required, write mode matches AE01', () => {
  assert.equal(shortId(full('ae01')), 'AE01')
  assert.notEqual(shortId(full('ae30') + '1'), 'AE30')
  assert.equal(profileOf(null).compatible, false)
  const characteristics = [{ uuid: full('ae01'), properties: ['write'] }, { uuid: 'ae02' }]
  const info = { services: [{ uuid: full('ae30'), characteristics }] }
  assert.equal(profileOf(info).compatible, false)
  characteristics.push({ uuid: 'AE03' })
  assert.equal(profileOf(info).compatible, true)
  assert.equal(profileOf(info).withResponse, true)
  characteristics[0].properties.push('writeWithoutResponse')
  assert.equal(profileOf(info).withResponse, false)
})
test('Status handles a DataView at an offset, arrays, buffers and optional trailers', () => {
  const b = Uint8Array.of(3, ...ok, 0, 0, 9)
  assert.deepEqual(readStatus(new DataView(b.buffer, 1, ok.length + 2)), expected)
  assert.deepEqual(readStatus(b.subarray(1, -3)), expected)
  assert.deepEqual(readStatus(Uint8Array.from(ok).buffer), expected)
  assert.deepEqual(readStatus([...ok, 255]), expected)
  assert.deepEqual(readStatus([...ok, 0]), expected)
  assert.deepEqual(readStatus([...ok, 0, 0]), expected)
})
test('Invalid checksum, unrelated opcode and partial status never give a battery reading', () => {
  for (const bad of [null, {}, ok.slice(0, 10), [...ok, 123, 255], ok.with(2, 170),
    ok.with(0, 0), ok.with(4, 6), ok.with(4, 13), statusRequest()]) {
    assert.equal(readStatus(bad), null)
  }
  assert.deepEqual(readStatus(ok.with(2, 179)), { error: 'authorization' })
})
test('No battery estimate on unknown values, genuine empty battery stays zero', () => {
  assert.equal(readStatus(ok.with(9, 255)).battery, null)
  assert.equal(readStatus(ok.with(9, 0)).battery, 0)
  assert.equal(readStatus(ok.with(9, 100)).battery, 100)
  assert.equal(readStatus(ok.with(10, 52)).state, 'hot')
  assert.equal(readStatus(ok.with(12, 1).with(13, 9)).state, 'paper')
  assert.equal(readStatus(ok.with(6, 1)).state, 'busy')
})
