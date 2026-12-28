const http = require('node:http'),
  fs = require('node:fs'),
  path = require('node:path')
const { randomUUID } = require('node:crypto')
const { newPage, context, useContext } = require('./lib/browser')
const { pickPage, repeatJob } = require('./lib/reuse')
const { normalize } = require('./lib/source-url')
const { read } = require('./lib/import')
const { enter, trusted, fill, navigate } = require('./lib/editor')
const platforms = require('./lib/platforms')
const { normalizeOptions, optionKey, hash } = require('./lib/options')
const { applyTopics } = require('./lib/topics')
const { finishMetadata } = require('./lib/metadata')
const { engagement, coverHosts } = require('./lib/engagement')
const port = Number(process.env.PORT || 4318)
let host = '127.0.0.1:' + port
const folder = process.env.DRAFTFLOW_DATA_DIR || path.join(__dirname, '.local')
fs.mkdirSync(folder, { recursive: true })
const cacheFile = path.join(folder, 'preview.json')
const historyFile = path.join(folder, 'history.json')
const settingsFile = path.join(folder, 'settings.json')
const load = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}
const history = load(historyFile, [])
const insights = engagement(path.join(folder, 'engagement.json'), context, history)
let saved = load(settingsFile, null)
const optionsFor = (url) => (saved?.url === url ? saved.options : normalizeOptions())
const keyFor = (url, id) => (saved?.url === url ? saved.keys[id] : '')
function optionKeys(options) {
  return Object.fromEntries(
    platforms.filter((p) => !p.skip).map((p) => [p.id, optionKey(options, p.id)]),
  )
}
if (saved?.options) {
  delete saved.options.covers?.xiaohongshu
  saved.keys = optionKeys(saved.options)
}
function saveOptions(url, input) {
  if (input === undefined) return
  const options = normalizeOptions(input)
  const next = { url, options, keys: optionKeys(options) }
  fs.writeFileSync(settingsFile, JSON.stringify(next))
  saved = next
}
let current = load(cacheFile, null),
  source,
  job,
  busy = false
const pages = new Map()
if (current && history[0]?.preview === current.id) {
  const { id, time, targets } = history[0]
  job = { id, time, targets, url: current.url, phase: 'done', detail: '', error: '', stopped: false }
}
function alive(p) {
  return p && !p.isClosed()
}
function errorText(e) {
  if (e.name === 'TimeoutError') return '页面响应超时，请确认网络并打开相应页面后重试。'
  if (/closed|destroyed|detached|Target crashed/i.test(e.message)) return '页面已关闭或刷新，请重试。'
  if (/^[a-z]|^page\.|^locator\./i.test(e.message))
    return '页面加载或写入失败，请检查登录、网络和编辑器后重试。'
  return e.message.slice(0, 180)
}
function snapshot() {
  const article = current && {
    ...current.article,
    parts: undefined,
    id: current.id,
    url: current.url,
    time: current.time,
  }
  return {
    busy,
    article,
    settings: !!current && saved?.url === current.url,
    job: job && {
      ...job,
      targets: job.targets.map((t) => ({
        ...t,
        changed: (t.optionKey || '') !== keyFor(job.url, t.id),
        open: alive(pages.get(t.id)) === true,
      })),
    },
    history,
    platforms: platforms.map(({ id, name, type, skip }) => ({ id, name, type, skip })),
  }
}
function record() {
  const row = {
    id: job.id,
    time: job.time,
    title: current?.article.title,
    preview: current?.id,
    document: hash(job.url),
    targets: job.targets,
  }
  if (history[0]?.id === row.id) history.shift()
  history.unshift(row)
  history.splice(30)
  fs.writeFileSync(historyFile, JSON.stringify(history))
}
async function editorWarning(id, p) {
  if (id !== 'juejin' || !alive(p)) return ''
  const text = await p.locator('.editor-header .status-text:visible').allInnerTexts()
  return text.some((s) => /错误|失败/.test(s)) ? '掘金状态栏提示保存异常，请保留编辑页并核对草稿。' : ''
}
async function processJob(ids, refresh) {
  const task = job
  busy = true
  task.error = ''
  task.stopped = false
  try {
    if (refresh || current?.url !== task.url) {
      task.phase = 'reading'
      task.detail = '正在连接飞书…'
      if (!alive(source)) {
        source = await newPage()
        await source.exposeFunction('draftProgress', (id, size) => {
          if (job?.id === id) job.detail = '正在读取飞书文档，已扫描 ' + size + ' 个区块'
        })
      }
      const article = await read(source, task.url, task.id)
      if (task.stopped) return
      current = { article, url: task.url, id: randomUUID(), time: Date.now() }
      fs.writeFileSync(cacheFile, JSON.stringify(current))
    }
    if (current.article.warnings.length) throw Error(current.article.warnings.join(' '))
    task.phase = 'filling'
    const prefs = optionsFor(task.url)
    for (const id of ids) {
      if (task.stopped) break
      const target = task.targets.find((x) => x.id === id)
      if (!target.managed) {
        const previous = history
          .filter((row) => row.document === hash(task.url))
          .map((row) => row.targets.find((t) => t.id === id))
          .find((t) => t?.managed)
        target.managed = structuredClone(previous?.managed || {})
      }
      const platform = {
        ...platforms.find((x) => x.id === id),
        subtitle: prefs.subtitle,
        managed: target.managed,
      }
      let p = pages.get(id)
      const sameDocument = target.state !== 'queued'
      Object.assign(target, { state: 'working', detail: '正在打开文章编辑页…' })
      try {
        const ctx = await context()
        const match = await pickPage(platform, current.article, p, ctx.pages(), sameDocument)
        p = match?.page || (await newPage())
        pages.set(id, p)
        if (task.stopped) break
        if (match?.complete) {
          target.detail = '正在核对已有编辑页…'
          await p.bringToFront()
        } else await navigate(p, platform)
        if (task.stopped) break
        const fields = await enter(
          p,
          platform,
          (n) => pages.set(id, n),
          () => task.stopped,
        )
        if (fields.state) {
          Object.assign(target, fields)
          continue
        }
        if (!match?.resume || p !== fields.p) platform.managed = target.managed = {}
        const check = () => {
          if (task.stopped) throw Error('任务已停止，请核对页面已有内容。')
          if (!trusted(fields.p, platform)) throw Error('编辑页已切换，写入已停止。')
          if (
            fields.frame &&
            fields.frame !== fields.p.mainFrame() &&
            !['about:blank', 'about:srcdoc'].includes(fields.frame.url()) &&
            !trusted(fields.frame, platform)
          )
            throw Error('文章内嵌页已变化，请核对。')
        }
        if (
          id === 'csdn' &&
          (!match?.complete || platform.managed.footer || platform.managed.pendingFooter)
        ) {
          if (await fields.frame.locator('.modal__publish-article:visible').count())
            throw Error('已有文章设置，需修改正文时请保留草稿并关闭设置面板后重试。')
          if (fields.previewOnly) {
            check()
            await fields.frame
              .locator('.nav-tab-group button.nav-tab-btn')
              .filter({ hasText: /^\s*Markdown\s*$/ })
              .click({ timeout: 2500 })
            fields.body = fields.frame.locator('pre.editor__inner[contenteditable=true]')
            await fields.body.waitFor({ state: 'visible', timeout: 3200 })
          }
        }
        const result = await fill(
          fields,
          platform,
          current.article,
          check,
          (s) => (target.detail = s),
          !!match?.resume && p === fields.p,
        )
        check()
        target.detail = id === 'xiaohongshu' ? '正在核对长文正文…' : '正在核对话题标签…'
        const topicNote = await applyTopics(fields, platform, current.article, prefs.tags, check)
        check()
        if (id !== 'xiaohongshu') target.detail = '正在处理封面…'
        const cover = await finishMetadata(
          fields,
          platform,
          current.article,
          prefs,
          check,
          (s) => (target.detail = s),
        )
        check()
        const warning = await editorWarning(id, fields.p)
        if (warning) cover.issues.unshift(warning)
        target.optionKey = keyFor(task.url, id)
        target.state = cover.issues.length ? 'manual' : result.state
        target.detail = [...cover.issues, ...cover.notes, topicNote, result.detail].join('')
      } catch (e) {
        Object.assign(target, { state: 'manual', detail: errorText(e) })
      }
    }
  } catch (e) {
    task.error = errorText(e)
  } finally {
    if (task.stopped)
      for (const t of task.targets)
        if (['working', 'queued'].includes(t.state))
          Object.assign(t, { state: 'manual', detail: '已停止，请检查当前内容。' })
    if (task.targets.length && task.phase === 'filling') {
      try {
        record()
      } catch {
        task.error = '本机无法保存记录，请检查磁盘空间。'
      }
    }
    task.phase = task.error ? 'error' : task.stopped ? 'stopped' : 'done'
    task.detail = ''
    busy = false
  }
}
async function action(a) {
  if (a.op === 'focus') {
    const p = a.id === 'source' ? source : pages.get(a.id)
    if (!alive(p)) throw Error('该窗口已关闭，请重试。')
    await p.bringToFront()
    return
  }
  if (a.op === 'stop' && busy) {
    job.stopped = true
    return
  }
  if (busy) throw Error('当前任务正在运行。')
  if (insights.busy && ['read', 'start', 'retry'].includes(a.op))
    throw Error('请等待互动数据同步完成后再分发。')
  if (a.op === 'clear') {
    history.length = 0
    current = null
    job = null
    fs.rmSync(cacheFile, { force: true })
    fs.rmSync(historyFile, { force: true })
    saved = null
    fs.rmSync(settingsFile, { force: true })
    return
  }
  if (a.op === 'retry') {
    if (!job || job.id !== a.job) throw Error('任务已变化，请刷新页面。')
    const ids = job.targets
      .filter((t) => t.state !== 'review' && (!a.id || a.id === t.id))
      .map((t) => t.id)
    if (!job.error && !ids.length) throw Error('没有待重试的平台。')
    if (a.options !== undefined && a.preview === current?.id && job.url === current?.url)
      saveOptions(job.url, a.options)
    void processJob(ids, !!job.error)
    return
  }
  if (a.op === 'start' || a.op === 'read') {
    const url = normalize(a.url)
    const ids = platforms
      .filter((t) => !t.skip && Array.isArray(a.ids) && a.ids.includes(t.id) && a.op === 'start')
      .map((t) => t.id)
    if (a.op === 'start' && !ids.length) throw Error('请选择至少一个文章平台。')
    if (a.op === 'start') {
      saveOptions(url, a.options)
      const remaining = repeatJob(job, current, url, ids, a.preview, pages)
      if (remaining !== false) {
        for (const id of ids) {
          const target = job.targets.find((t) => t.id === id)
          if ((target.optionKey || '') !== keyFor(url, id) && !remaining.includes(id)) remaining.push(id)
        }
        if (remaining.length) void processJob(remaining, false)
        return
      }
    }
    job = {
      id: randomUUID(),
      url,
      time: Date.now(),
      targets: ids.map((id) => ({ id, state: 'queued', detail: '等待处理' })),
    }
    void processJob(ids, a.op === 'read' || current?.id !== a.preview)
    return
  }
  throw Error('操作无效。')
}
function send(res, x, code = 200) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(x))
}
const assets = new Map()
for (const dir of ['public', 'node_modules/lucide-static/icons', 'node_modules/simple-icons/icons']) {
  const prefix = dir === 'public' ? '/' : dir.includes('lucide') ? '/icons/' : '/brands/'
  for (const name of fs.readdirSync(path.join(__dirname, dir)))
    if (/\.(svg|html|js|css)$/.test(name)) assets.set(prefix + name, path.join(__dirname, dir, name))
}
const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: " + coverHosts.flatMap((host) => ['https://' + host, 'https://*.' + host]).join(' ') +
      "; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'",
  )
  res.setHeader('Referrer-Policy', 'no-referrer')
  if (req.headers.host !== host || (req.headers['sec-fetch-site'] === 'cross-site' && req.url !== '/'))
    return send(res, {}, 403)
  const url = req.url
  try {
    if (req.method === 'POST' && (url === '/api/action' || url === '/api/engagement')) {
      if (req.headers.origin !== 'http://' + host || req.headers['content-type'] !== 'application/json')
        return send(res, {}, 403)
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        body += chunk
        if (body.length > 32000000) throw Error('封面总大小过大，请减少图片或缩小尺寸。')
      }
      const input = JSON.parse(body)
      if (url === '/api/engagement') {
        if (busy && ['sync', 'details'].includes(input.op)) throw Error('请等待分发任务完成后再同步。')
        await insights.action(input)
        return send(res, insights.snapshot())
      }
      await action(input)
      return send(res, snapshot())
    }
    if (req.method !== 'GET') return send(res, {}, 405)
    if (url === '/api/state') return send(res, snapshot())
    if (url === '/api/engagement') return send(res, insights.snapshot())
    if (current && url === '/api/settings/' + current.id) return send(res, optionsFor(current.url))
    if (current && url === '/api/preview/' + current.id) return send(res, current.article.parts)
    const file = assets.get(url === '/' ? '/index.html' : url)
    if (!file) return send(res, {}, 404)
    const types = {
      '.js': 'application/javascript',
      '.css': 'text/css',
      '.svg': 'image/svg+xml',
      '.html': 'text/html',
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] + '; charset=utf-8' })
    fs.createReadStream(file).pipe(res)
  } catch (e) {
    send(res, { error: errorText(e) }, 400)
  }
})
const openApp = () => {
  if (process.argv.includes('--open') && process.platform === 'win32')
    require('node:child_process').execFile('explorer.exe', ['http://' + host + '/'])
}
server.on('error', async (err) => {
  if (err.code === 'EADDRINUSE') {
    try {
      const state = await fetch('http://' + host + '/api/state', {
        redirect: 'error',
        signal: AbortSignal.timeout(2000),
      })
      if ((await state.json()).platforms?.[0]?.id === 'wechat') {
        openApp()
        return
      }
    } catch {}
  }
  console.error(err.message)
  process.exitCode = 1
})
function start(tabs = new Map(), sourceTab) {
  if (alive(sourceTab)) source = sourceTab
  const attached = [...tabs.values()].find(alive)
  if (attached) useContext(attached.context())
  for (const [id, page] of tabs) if (alive(page)) pages.set(id, page)
  const previous = job
  const target = previous?.targets.find((t) => t.id === 'juejin')
  if (target?.state === 'review' && pages.has(target.id)) {
    editorWarning(target.id, pages.get(target.id))
      .then((note) => {
        if (!note || busy || previous !== job || target.state !== 'review') return
        target.state = 'manual'
        target.detail = note + target.detail
        record()
      })
      .catch(() => {})
  }
  return server.listen(port, '127.0.0.1', () => {
    host = '127.0.0.1:' + server.address().port
    console.log('DraftFlow  http://' + host)
    openApp()
  })
}
if (require.main === module) start()
module.exports = { start }
