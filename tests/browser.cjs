// Run from the repository root with Playwright available to Node. No BLE hardware is used.
const { chromium, webkit, devices } = require('playwright')
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { once } = require('node:events')

const docs = path.resolve(__dirname, '../docs')
const serve = http.createServer((req, res) => {
  const name = req.url === '/' ? 'index.html' : req.url.slice(1)
  if (!fs.readdirSync(docs).includes(name)) return res.writeHead(404).end()
  const mime = { '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.html': 'text/html' }
  res.writeHead(200, { 'Content-Type': mime[path.extname(name)] + '; charset=utf-8' })
  res.end(fs.readFileSync(path.join(docs, name)))
})

function simulate(scenario) {
  const calls = window.calls = []
  const device = { id: 'TEST-PRIVATE-IDENTIFIER', name: 'MXW01-testname' }
  const queue = new Map()
  const event = (type, data) => queue.get('bluetooth.' + type)?.(data)
  const full = id => '0000' + id + '-0000-1000-8000-00805f9b34fb'
  const response = new Uint8Array([5,34,33,161,1,8,0,0,0,0,81,27,0,0,0,0,0,5])
  Object.defineProperty(navigator, 'bluetooth', {
    configurable: true, value: { requestDevice() { calls.push('wrong-bridge'); throw Error('beacio') } },
  })
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { async writeText(value) {
      if (scenario === 'manual') throw Error('unavailable')
      window.copied = value
    } },
  })
  if (scenario === 'safari') return

  const aura = {
    capabilities: async () => ({ appClip: scenario !== 'browser', bluetooth: true }),
    on(type, callback) { queue.set(type, callback); return () => queue.delete(type) },
    bluetooth: {
      state() {
        calls.push('state')
        if (scenario === 'denied') throw Error('permission denied ' + device.id)
        return 'poweredOn'
      },
      scan() {
        calls.push('scan')
        event('discovered', { name: '<img src=x onerror=alert()>', id: 'unrelated' })
        if (scenario === 'empty') return
        event('discovered', device)
        event('discovered', device)
      },
      stopScan() { calls.push('stop') },
      async connect(id) {
        if (id !== device.id) throw Error('Wrong device')
        calls.push('connect')
        const chars = scenario === 'wrong' ? ['ae01', 'ae02'] : ['ae01', 'ae02', 'ae03']
        return { id, services: [{ uuid: full('ae30'), characteristics: chars.map(c => ({
          uuid: full(c), properties: c === 'ae02' ? ['notify'] : ['writeWithoutResponse'],
        })) }] }
      },
      startNotifications(id, service, char) {
        calls.push(['subscribe', service, char])
      },
      write(id, service, char, data, options) {
        calls.push(['write', service, char, Array.from(data), options.withoutResponse])
        if (scenario === 'lost') return event('disconnected', { id })
        if (scenario === 'silent') return
        event('notification', { id, service: full('ae30'), characteristic: full('ae02'),
          value: new DataView(response.buffer, 1, response.byteLength - 2) })
      },
      stopNotifications() { calls.push('unsubscribe') },
      disconnect() { calls.push('disconnect') },
    },
  }
  if (scenario === 'partial') delete aura.bluetooth.write
  if (scenario === 'late') window.inject = () => { window.Aura = aura }
  else window.Aura = aura
}

async function fit(page) {
  const result = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - innerWidth,
    minHeight: document.getElementById('primary').getBoundingClientRect().height,
  }))
  assert.ok(result.overflow <= 1, 'horizontal overflow ' + result.overflow)
  assert.ok(result.minHeight >= 44)
}

async function run(browser, url, profile, scenario) {
  const context = await browser.newContext(profile ? devices[profile] : { viewport: { width: 1280, height: 900 } })
  try {
    const errors = [], requests = []
    const page = await context.newPage()
    page.setDefaultTimeout(5800)
    page.on('pageerror', err => errors.push(err.message))
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
    page.on('request', req => requests.push(req.url()))
    await page.addInitScript(simulate, scenario)
    await page.goto(url, { waitUntil: 'load' })
    const button = page.locator('#primary')
    await page.waitForSelector('#primary:enabled')
    const report = () => page.locator('#report').textContent()
    const calls = () => page.evaluate(() => window.calls)
    const hasText = (selector, phrase) => page.locator(selector).filter({ hasText: phrase }).waitFor({ state: 'attached' })
    assert.deepEqual(await calls(), [])
    await fit(page)

    if (['safari', 'partial', 'late'].includes(scenario)) {
      await hasText('#primary', 'Скопировать ссылку')
      if (scenario === 'safari') {
        await button.click()
        assert.equal(await page.evaluate(() => window.copied), url)
        await page.locator('#help summary').click()
        await fit(page)
        await page.setViewportSize({ width: 320, height: 620 })
        await fit(page)
      }
      if (scenario === 'late') {
        await page.evaluate(() => window.inject())
        await hasText('#primary', 'Найти MXW01')
      }
      if (scenario === 'partial') assert.match(await report(), /write=0/)
      assert.deepEqual(await calls(), [])
    } else {
      await hasText('#bridgeStep', scenario === 'browser' ? 'Браузер' : 'App Clip')
      await button.click()
      if (scenario === 'denied') {
        await hasText('#message', 'Нет разрешения')
        assert.deepEqual(await calls(), ['state'])
      } else if (scenario === 'empty') {
        await page.locator('#nearby summary').click()
        assert.equal(await page.locator('#others img').count(), 0)
        await button.click()
        await hasText('#message', 'отменена')
        assert.deepEqual(await calls(), ['state', 'scan', 'stop'])
      } else {
        const printer = page.locator('#printers .device')
        await printer.waitFor()
        assert.equal(await printer.count(), 1)
        if (scenario === 'cancel') {
          await button.click()
          await hasText('#message', 'отменена')
          assert.deepEqual(await calls(), ['state', 'scan', 'stop'])
        } else {
          if (scenario === 'clip') {
            await page.setViewportSize({ width: 844, height: 390 })
            await fit(page)
            await page.setViewportSize({ width: 390, height: 844 })
          }
          await printer.click()
          if (scenario === 'lost') await hasText('#message', 'Связь прервалась')
          else if (scenario === 'wrong') await hasText('#message', 'Запрос не отправлен')
          else if (scenario === 'silent') {
            await hasText('#report', 'Ответ A1')
            await page.evaluate(() => dispatchEvent(new Event('pagehide')))
            await hasText('#message', 'сворачивании')
            await page.evaluate(() => dispatchEvent(new Event('pageshow')))
            assert.match(await report(), /hidden/)
          } else {
            await hasText('#batteryStep', '81 %')
          }
          const history = await calls()
          const writes = history.filter(x => x[0] === 'write')
          if (scenario === 'wrong') assert.equal(writes.length, 0)
          else {
            assert.deepEqual(writes, [['write','AE30','AE01',[34,33,161,0,1,0,0,0,255],true]])
            assert.deepEqual(history[4], ['subscribe','AE30','AE02'])
          }
          assert.equal(history.at(-1), 'disconnect')
        }
      }
    }
    await page.locator('#copyReport').click()
    if (scenario === 'manual') {
      await page.locator('#manualCopy').waitFor()
      assert.equal(await page.locator('#manualCopy').inputValue(), await report())
    } else {
      await hasText('#notice', 'Отчёт скопирован')
      assert.equal(await page.evaluate(() => window.copied), await report())
    }
    assert.doesNotMatch(await report(), /TEST-PRIVATE|testname|unrelated|onerror|permission denied/i)
    assert.ok(!(await calls()).includes('wrong-bridge'))
    await page.locator('#diagnostics summary').click()
    await fit(page)
    assert.deepEqual(errors, [])
    assert.ok(requests.every(resource => resource.startsWith(url)), 'unexpected network request')
    console.log('PASS', profile || 'Chromium', scenario)
  } finally { await context.close() }
}

async function main() {
  let url = process.argv[2]
  if (!url) {
    serve.listen(0, '127.0.0.1')
    await once(serve, 'listening')
    url = 'http://127.0.0.1:' + serve.address().port + '/'
  }
  const matrix = [
    ['iPhone 15','browser'], ['iPhone 15','safari'], ['iPhone 15','clip'],
    ['iPhone 13 Mini','denied'], ['iPad Pro 11','clip'],
    ['iPhone 15','partial'], ['iPhone 15','late'], ['iPhone 15','cancel'],
    ['iPhone 15','manual'], ['iPhone 15','wrong'], ['iPhone 15','silent'],
    ['iPhone 15','lost'], ['iPhone 15','empty'],
  ]
  if (process.env.SMOKE) matrix.splice(5)
  async function suite(browser, cases) {
    try {
      for (const [profile, scenario] of cases) await run(browser, url, profile, scenario)
    } finally { await browser.close() }
  }
  const results = await Promise.allSettled([
    webkit.launch().then(browser => suite(browser, matrix)),
    chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {})
      .then(browser => suite(browser, [[null,'clip'], [null,'safari']])),
  ])
  for (const result of results) if (result.status === 'rejected') throw result.reason
}
main().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => serve.close())
