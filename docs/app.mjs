import { Probe, inspect } from './bridge.mjs'

const VERSION = '1.0.0'
const el = id => document.getElementById(id)
const primary = /** @type {HTMLButtonElement} */ (el('primary'))
const nearby = /** @type {HTMLDetailsElement} */ (el('nearby'))
const arrow = /** @type {HTMLTemplateElement} */ (el('arrow'))
const text = (id, value) => { el(id).textContent = value }
const label = value => value ? 'да' : 'нет'
const ios = navigator.userAgent.match(/(?:CPU (?:iPhone )?OS|iPhone OS) (\d+)/)
const hasWebBLE = typeof navigator.bluetooth?.requestDevice === 'function'
const rows = new Map()
const stageNames = {
  idle: 'Ожидание', access: 'Доступ', state: 'Bluetooth', search: 'Поиск', choose: 'Выбор',
  connect: 'Подключение', profile: 'Профиль', subscribe: 'Подписка AE02',
  request: 'Запрос A1', reply: 'Ответ A1', done: 'Готово',
}
const errors = {
  denied: 'Нет разрешения. Разрешите Bluetooth для Clearpage в настройках iPhone и повторите проверку.',
  unsupported: 'Bluetooth недоступен в этом режиме. Откройте страницу из избранного Clearpage.',
  off: 'Включите Bluetooth в настройках iPhone и запустите проверку заново.',
  cancelled: 'Проверка отменена. Для нового поиска нажмите кнопку.',
  hidden: 'Проверка остановлена при сворачивании. Нажмите кнопку и оставьте экран включённым.',
  empty: 'Принтер не найден. Включите MXW01, отключите его от других приложений и повторите поиск.',
  expired: 'Время выбора истекло. Запустите поиск ещё раз.',
  timeout: 'Clearpage не ответил вовремя. Повторите проверку, не сворачивая страницу.',
  lost: 'Связь прервалась. Проверьте питание принтера и расстояние до него.',
  profile: 'Не найдены все каналы MXW01. Запрос не отправлен. Проверьте выбор принтера и скопируйте отчёт.',
  silent: 'Запрос отправлен, но принтер не ответил. Скопируйте отчёт, чтобы проверить связь.',
  authorization: 'Принтер запросил авторизацию. Проверка остановлена.',
  failure: 'Проверка прервалась. Скопируйте отчёт с этапом ошибки.',
}
const printerState = {
  ok: 'Принтер ответил.', paper: 'Нет бумаги.', hot: 'Принтер перегрелся.', low: 'Низкий заряд.',
  printer: 'Принтер сообщил об ошибке.', busy: 'Принтер занят.',
}
const failures = {
  denied: 'Нет разрешения', off: 'Bluetooth выключен', empty: 'Не найден',
  lost: 'Связь прервана', profile: 'Другой профиль', silent: 'Нет ответа',
  authorization: 'Нужна авторизация', timeout: 'Тайм-аут', unsupported: 'Недоступен',
}

let active = null
let session = {}
let api, caps, bridge, detectId = 0
let noticeTimer
text('version', 'v' + VERSION)

function line(id, value, kind) {
  const row = el(id)
  row.querySelector('strong').textContent = value
  if (kind) row.dataset.value = kind
  else delete row.dataset.value
}

function action(icon, label, cancel = false) {
  el('actionIcon').setAttribute('href', '#' + icon)
  text('actionLabel', label)
  primary.classList.toggle('cancel', cancel)
  primary.disabled = false
}

function tell(message, tone = '') {
  text('message', message)
  document.querySelector('.test').setAttribute('data-tone', tone)
}

function mode() {
  if (!api.aura) return 'Вне Clearpage'
  if (bridge?.__mock) return 'Симуляция'
  if (caps?.appClip === true) return 'App Clip'
  if (caps?.appClip === false) return 'Браузер'
  return 'Режим неизвестен'
}

function makeReport() {
  const p = session.profile
  const flags = Object.entries(api.support).map(([k, ok]) => k + '=' + Number(ok)).join(' ')
  const lines = [
    'MiniPrint · Clearpage v' + VERSION,
    (ios ? 'iOS ' + ios[1] : 'Web') + ' · ' + mode() + ' · secure=' + Number(window.isSecureContext),
    'Aura=' + Number(api.aura) + ' bluetooth=' + Number(api.bluetooth) + ' events=' + (api.aura ? api.events : '—'),
    'capabilities.bluetooth=' + (typeof caps?.bluetooth === 'boolean' ? Number(caps.bluetooth) : '?'),
    'Web Bluetooth=' + Number(hasWebBLE) + ' (не используется)',
    flags,
    'Этап · ' + stageNames[session.step],
    'Поиск · найдено ' + (session.count || 0) + ' · имя MXW01 ' + label(session.match),
  ]
  if (p) lines.push('AE30=' + Number(p.service) + ' AE01=' + Number(p.cmd) + ' AE02=' + Number(p.rx) + ' AE03=' + Number(p.data))
  if (session.sent) lines.push('Запрос A1 · отправлен · без ответа на запись ' + label(!p.withResponse))
  if (session.ignored) lines.push('Другие уведомления · ' + session.ignored)
  if (session.result) lines.push('Состояние · ' + session.result.state + ' · заряд ' + battery(session.result))
  lines.push('Ошибка · ' + (session.error || 'нет'))
  return lines.join('\n')
}

function report() { text('report', makeReport()) }
function battery(result) { return result.battery === null ? 'Нет данных' : result.battery + ' %' }

function availability() {
  const ok = window.isSecureContext && api.ready && caps?.bluetooth !== false
  line('bridgeStep', !api.aura ? 'Не обнаружен' : ok ? mode() : 'Нет доступа', ok ? 'ok' : 'bad')
  if (active || !['idle', 'access'].includes(session.step)) return
  session.step = ok ? 'idle' : 'access'
  session.error = ok ? '' : !window.isSecureContext ? 'insecure' : !api.aura ? 'noAura' : 'missingAPI'
  el('retry').hidden = ok
  if (ok) {
    tell('Включите принтер и держите его рядом. Отключите MXW01 от других приложений.')
    action('bluetooth', 'Найти MXW01')
  } else {
    tell(!window.isSecureContext ? 'Для проверки откройте страницу по HTTPS.'
      : !api.aura ? 'Откройте ссылку в Clearpage Browser, добавьте страницу в Favorites и обновите её.'
      : 'Нет доступа к Bluetooth. Сохраните страницу в Favorites и обновите её. Если это App Clip, скопируйте отчёт.')
    action('copy', 'Скопировать ссылку')
  }
}

function detect() {
  if (active) return
  const id = ++detectId
  bridge = window.Aura
  api = inspect(bridge)
  caps = null
  session = { step: 'idle' }
  line('deviceStep', '—')
  line('batteryStep', '—')
  el('level').hidden = true
  availability()
  report()
  // Reading capabilities does not ask for Bluetooth. A missing method is reported,
  // never substituted with beacio or the browser's own Web Bluetooth implementation.
  if (typeof bridge?.capabilities === 'function') {
    Promise.resolve().then(() => bridge.capabilities()).then(result => {
      if (id !== detectId) return
      caps = result
      api = inspect(bridge)
      availability()
      report()
    }).catch(() => {})
  }
}

function discover(item) {
  session.match ||= item.match
  session.count = item.count
  if (!item.select) return
  const key = item.index
  let row = rows.get(key)
  if (!row) {
    row = document.createElement('button')
    row.type = 'button'
    row.className = 'device'
    row.append(document.createElement('span'), arrow.content.cloneNode(true))
    rows.set(key, row)
  }
  row.firstElementChild.textContent = item.name || 'Без имени · ' + (key + 1)
  row.onclick = item.select
  el(item.match ? 'printers' : 'others').append(row)
  const count = el('others').childElementCount
  nearby.hidden = count === 0
  text('count', '(' + count + ')')
  el('picker').hidden = false
  if (session.match) {
    line('deviceStep', 'Выберите MXW01', 'wait')
    tell('Нажмите на свой принтер в списке, чтобы запросить заряд.')
  }
}

function clearPicker() {
  el('picker').hidden = true
  nearby.hidden = true
  nearby.open = false
  el('printers').replaceChildren()
  el('others').replaceChildren()
  rows.clear()
}

function update(step, data) {
  if (step === 'found') discover(data)
  else if (step === 'ignored') session.ignored = (session.ignored || 0) + 1
  else {
    session.step = step
    if (step === 'search') {
      tell('Ищем MXW01 рядом. Если появится запрос iOS, разрешите Bluetooth.')
      line('deviceStep', 'Поиск…', 'wait')
    } else if (step === 'choose') {
      tell(session.match ? 'Выберите свой MXW01 в списке.' : 'Имя MXW01 не найдено. Проверьте другие устройства или повторите поиск.')
      line('deviceStep', 'Ожидает выбора', 'wait')
    } else if (step === 'connect') {
      clearPicker()
      tell('Подключаемся и проверяем каналы MXW01. Оставьте страницу открытой.')
      line('deviceStep', 'Подключение…', 'wait')
    } else if (step === 'profile') session.profile = data
    else if (step === 'subscribe' || step === 'request') {
      tell('Запрашиваем состояние принтера. Это займёт несколько секунд.')
      line('deviceStep', 'Подключён', 'ok')
      line('batteryStep', 'Проверка…', 'wait')
    } else if (step === 'reply') session.sent = true
  }
  report()
}

async function start() {
  if (active) {
    active.cancel()
    return
  }
  if (session.step === 'access') {
    await copy(location.origin + location.pathname, 'Ссылка скопирована')
    return
  }
  if (bridge !== window.Aura || !inspect(bridge).ready) {
    detect()
    return
  }
  session = { step: 'state' }
  el('level').hidden = true
  el('manualCopy').hidden = true
  tell('Разрешите доступ к Bluetooth, если появится запрос iOS.')
  line('deviceStep', 'Проверка…', 'wait')
  line('batteryStep', '—')
  action('cancel', 'Отменить', true)
  report()
  active = new Probe(bridge, update)
  const result = await active.run()
  active = null
  clearPicker()
  if (result.error) {
    session.error = result.error
    const cancelled = ['cancelled', 'hidden', 'expired'].includes(result.error)
    tell(errors[result.error] || errors.failure, cancelled ? '' : 'error')
    line('deviceStep', cancelled ? 'Остановлено' : failures[result.error] || 'Сбой проверки', cancelled ? null : 'bad')
    line('batteryStep', '—')
    action('refresh', 'Повторить поиск')
  } else {
    session.step = 'done'
    session.result = result
    text('level', battery(result))
    el('level').hidden = result.battery === null
    tell((printerState[result.state] || '') +
      (result.battery === null ? ' Заряд не указан.' : '') + ' Соединение закрыто.')
    line('deviceStep', 'MXW01 ответил', 'ok')
    line('batteryStep', battery(result), result.battery === null ? null : 'ok')
    action('refresh', 'Проверить ещё раз')
  }
  report()
}

async function copy(value, success) {
  clearTimeout(noticeTimer)
  const field = /** @type {HTMLTextAreaElement} */ (el('manualCopy'))
  field.hidden = true
  try {
    await navigator.clipboard.writeText(value)
    text('notice', success)
  } catch {
    field.hidden = false
    field.value = value
    field.focus()
    field.select()
    field.setSelectionRange(0, value.length)
    field.scrollIntoView({ block: 'center' })
    text('notice', 'Удерживайте выделенный текст и выберите «Скопировать»')
  }
  noticeTimer = setTimeout(() => text('notice',''), 3000)
}

primary.addEventListener('click', start)
el('copyReport').addEventListener('click', () => copy(makeReport(), 'Отчёт скопирован'))
el('retry').addEventListener('click', () => {
  detect()
  if (!api.ready) tell('Пока нет доступа. Откройте страницу в Clearpage, сохраните в Favorites и перезагрузите её.')
})
window.addEventListener('pagehide', () => active?.cancel('hidden'))
function checkInjection() {
  if (!active && session.step === 'access' && window.Aura &&
      (bridge !== window.Aura || !api.ready || caps?.bluetooth === false)) detect()
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) active?.cancel('hidden')
  else checkInjection()
})
window.addEventListener('pageshow', checkInjection)
detect()
for (const ms of [300, 1200, 3000, 6000]) setTimeout(checkInjection, ms)
