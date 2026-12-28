const $ = (id) => document.getElementById(id)
const icon = (name) => '<i data-i="' + name + '"></i>'
const esc = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const status = {
  queued: '排队中',
  working: '填写中',
  review: '待审核',
  manual: '需检查',
  login: '待登录',
  skip: '已跳过',
}
const fmt = (n) => n.toLocaleString('en-US')
const paintIcons = () =>
  document
    .querySelectorAll('i[data-i]:not([style])')
    .forEach((i) => (i.style.maskImage = 'url("/icons/' + i.dataset.i + '.svg")'))
const logo = (id) =>
  '<span class="logo ' +
  id +
  '"><i style="mask-image:url(/' +
  (id === 'channels' ? 'icons/video' : 'brands/' + (id === 'douyin' ? 'tiktok' : id)) +
  '.svg)"></i></span>'
let data,
  loaded,
  toastTimer,
  polling,
  requesting = false
function toast(s) {
  clearTimeout(toastTimer)
  $('toast').textContent = s
  $('toast').hidden = false
  if (document.querySelector('dialog[open]')) document.querySelector('dialog[open]').append($('toast'))
  else document.body.append($('toast'))
  toastTimer = setTimeout(() => ($('toast').hidden = true), 3600)
}
function ids() {
  return [...document.querySelectorAll('.tile input:checked')].map((x) => x.value)
}
function match() {
  return (
    data?.article &&
    $('url')
      .value.trim()
      .replace(/[?#].*/, '')
      .replace(/\/$/, '') === data.article.url
  )
}
function update() {
  if (!data) return
  settings.load()
  const count = ids().length,
    max = data.platforms.filter((t) => !t.skip).length
  $('total').textContent = '已选 ' + count + ' 个'
  $('all').textContent = count === max ? '取消全选' : '全选'
  $('clear').hidden = !$('url').value
  $('origin').hidden = !match()
  $('article').hidden = !match() || loaded !== data.article.id
  $('empty').hidden = !$('article').hidden
  $('copy').disabled = $('save').disabled = $('article').hidden
  $('url').disabled = $('clear').disabled = $('read').disabled = $('all').disabled = data.busy
  document.querySelectorAll('.tile input').forEach((i) => (i.disabled = data.busy))
  $('start').disabled = !data.busy && (!count || !$('url').value.trim() || settings.loading())
  const previous =
    match() && data.job?.url === data.article.url && !data.job.error ? data.job.targets : []
  const remaining = ids().filter(
    (id) => !previous.some((t) => t.id === id && t.state === 'review' && t.open !== false && !t.changed),
  ).length
  $('start').dataset.results = count && !remaining && !settings.changed() ? 'true' : 'false'
  $('start').querySelector('span').textContent = data.busy
    ? '查看任务进度'
    : settings.changed() && previous.length
      ? '更新草稿设置'
      : count && !remaining
        ? '查看分发结果'
        : remaining < count
          ? '继续分发（' + remaining + ' 个平台）'
          : '一键分发' + (count ? '（' + count + ' 个平台）' : '')
  $('read').innerHTML = match() ? icon('refresh-cw') + '重新读取' : icon('file-input') + '读取文档'
  const a = data.article
  let summary = '支持飞书新版文档及知识库中的文档'
  if (match()) {
    const date = new Date(a.time).toLocaleString('zh-CN', { hour12: false })
    summary =
      '<b title="读取时间 ' +
      date +
      '">' +
      icon('circle-check') +
      '已读取</b><em></em>' +
      fmt(a.count) +
      ' 字<em></em>' +
      a.images +
      ' 张图片'
    if (a.warnings.length) summary = '<span class="warn">' + esc(a.warnings.join(' ')) + '</span>'
  }
  if (data.busy)
    summary =
      '<button class="link" id="reopen">查看进度</button>' + esc(data.job.detail || '正在处理分发任务')
  else if (data.job?.targets.length || data.job?.error)
    summary += '<button style="margin-left:auto" class="link small" id="reopen">查看任务</button>'
  $('summary').innerHTML = summary
  if ($('reopen')) $('reopen').onclick = () => openDialog('progress')
  paintIcons()
}
function openDialog(id) {
  if (!$(id).open) $(id).showModal()
}
function renderJob() {
  const j = data.job
  if (!j) return
  $('jobTitle').textContent = j.error
    ? '读取未完成'
    : data.busy
      ? j.phase === 'reading'
        ? '读取文档'
        : '分发进度'
      : j.stopped
        ? '任务已停止'
        : j.targets.length
          ? '分发结果'
          : '已读取文档'
  let html = j.error
    ? '<p class="error">' + esc(j.error) + '</p>'
    : j.detail
      ? '<p>' + esc(j.detail) + '</p>'
      : ''
  if (!j.error)
    for (const t of j.targets) {
      const plat = data.platforms.find((p) => p.id === t.id)
      const focus = !['queued', 'working'].includes(t.state)
      html +=
        '<div class="row">' +
        logo(t.id) +
        '<div><strong>' +
        plat.name +
        '</strong> · <span class="' +
        t.state +
        '">' +
        status[t.state] +
        '</span><small>' +
        esc((!data.busy && t.changed && t.state === 'review' ? '有设置尚未应用。' : '') + t.detail) +
        '</small></div>' +
        (focus ? '<button class="link" data-focus="' + t.id + '">打开页面</button>' : '') +
        (focus && !data.busy && t.state !== 'review'
          ? '<button class="link" data-retry="' + t.id + '">重试</button>'
          : '') +
        '</div>'
    }
  if ($('jobList').innerHTML !== html) $('jobList').innerHTML = html
  $('jobButtons').innerHTML = data.busy
    ? '<button class="link" data-close>收起</button><button class="secondary" id="stop" ' +
      (j.stopped ? 'disabled' : '') +
      '>' +
      (j.stopped ? '正在停止' : '停止任务') +
      '</button>'
    : (j.error ? '<button class="link" data-focus="source">打开飞书窗口</button>' : '') +
      (j.error || j.targets.some((t) => t.state !== 'review')
        ? '<button class="secondary" data-retry="">' +
          (j.error
            ? '重新读取'
            : j.targets.filter((t) => t.state !== 'review').every((t) => t.state === 'login')
              ? '登录后重试'
              : '重试未完成的平台') +
          '</button>'
        : '<button class="secondary" data-close>完成</button>')
}
async function refresh(s) {
  const first = !data
  data = s
  if (first) {
    $('tiles').innerHTML = s.platforms
      .map(
        (t) =>
          '<label class="tile ' +
          (t.skip ? 'off' : '') +
          '">' +
          logo(t.id) +
          '<span><strong>' +
          t.name +
          '</strong><small>' +
          t.type +
          '</small></span>' +
          (t.skip
            ? '<span>已跳过</span>'
            : '<input type="checkbox" value="' + t.id + '" checked aria-label="' + t.name + '">') +
          '</label>',
      )
      .join('')
    $('url').value = s.job?.url || s.article?.url || ''
  }
  update()
  renderJob()
  $('list').innerHTML = s.history
    .map(
      (r) =>
        '<div class="logline"><strong>' +
        esc(r.title) +
        '</strong><small>' +
        new Date(r.time).toLocaleString('zh-CN') +
        '</small><p>' +
        r.targets
          .map((t) => s.platforms.find((x) => x.id === t.id)?.name + ' · ' + status[t.state])
          .join('　') +
        '</p>' +
        (s.job?.id === r.id ? '<button class="link" id="latest">查看任务</button>' : '') +
        '</div>',
    )
    .join('')
  if ($('latest')) $('latest').onclick = () => openDialog('progress')
  if (!s.busy && s.job && !s.job.targets.length && !s.job.error && $('progress').open)
    $('progress').close()
  if (!s.article) {
    loaded = null
    $('article').replaceChildren()
  } else if (loaded !== s.article.id) {
    const a = s.article
    const r = await fetch('/api/preview/' + a.id)
    if (!r.ok) return
    const parts = await r.json()
    if (data.article?.id !== a.id) return
    $('article').innerHTML =
      '<h1>' +
      esc(a.title) +
      '</h1>' +
      parts
        .map((p) =>
          p.image
            ? '<figure style="text-align:' +
              p.align +
              '"><img src="' +
              p.image +
              '" width="' +
              p.width +
              '" alt="文档插图"></figure>'
            : p.html,
        )
        .join('')
    $('article')
      .querySelectorAll('a')
      .forEach((a) => {
        a.target = '_blank'
        a.rel = 'noopener noreferrer'
      })
    $('reader').scrollTop = 0
    loaded = a.id
    update()
  }
}
function schedule() {
  clearTimeout(polling)
  polling = setTimeout(sync, data?.busy ? 850 : 8000)
}
async function sync() {
  if (requesting) return
  requesting = true
  try {
    const s = await (await fetch('/api/state')).json()
    $('online').innerHTML = '<s></s>本地服务在线'
    $('online').classList.remove('offline')
    if (!data || data.busy || JSON.stringify(data) !== JSON.stringify(s)) await refresh(s)
  } catch {
    $('online').classList.add('offline')
    $('online').innerHTML = '<s></s>本地服务离线'
  } finally {
    requesting = false
    schedule()
  }
}
async function act(op, extra = {}) {
  if (requesting) {
    await new Promise((r) => setTimeout(r, 110))
    return act(op, extra)
  }
  requesting = true
  try {
    const res = await fetch('/api/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op, ...extra }),
    })
    const s = await res.json()
    if (!res.ok) {
      toast(s.error || '操作未成功')
      return
    }
    if (op === 'start' || (op === 'retry' && extra.options)) settings.applied()
    if (op === 'clear') settings.reset()
    await refresh(s)
    if (['read', 'start', 'retry'].includes(op)) openDialog('progress')
  } catch {
    toast('无法连接本地服务，请确认应用已启动。')
  } finally {
    requesting = false
    schedule()
  }
}
function tab(view) {
  if (view !== 'insights' && location.hash === '#insights') history.replaceState(null, '', location.pathname)
  for (const [button, section] of [['home', 'work'], ['records', 'logs'], ['insightsTab', 'insights']]) {
    $(section).hidden = view !== section
    $(button).classList.toggle('active', view === section)
  }
}
$('home').onclick = () => tab('work')
$('records').onclick = () => tab('logs')
$('help').onclick = () => openDialog('guide')
$('copyGuide').onclick = async () => {
  const steps = Array.from($('guide').querySelectorAll('ol > li'), (item, index) => {
    return (index + 1) + '. ' + item.textContent.trim().replace(/\s+/g, ' ')
  })
  const markdown = '# 稿桥 DraftFlow 使用帮助\n\n' + steps.join('\n') + '\n'
  try {
    await navigator.clipboard.writeText(markdown)
    toast('已复制 Markdown，可直接粘贴给 AI。')
  } catch {
    toast('复制失败，请允许剪贴板访问后重试。')
  }
}
$('tiles').onchange = update
$('all').onclick = () => {
  const all = $('all').textContent === '全选'
  document.querySelectorAll('.tile input').forEach((x) => (x.checked = all))
  update()
}
$('url').oninput = update
$('clear').onclick = () => {
  $('url').value = ''
  $('url').focus()
  update()
}
$('origin').onclick = () => {
  if (match()) window.open(data.article.url, '_blank', 'noopener,noreferrer')
}
$('read').onclick = () => act('read', { url: $('url').value })
$('start').onclick = () =>
  data.busy || $('start').dataset.results === 'true'
    ? openDialog('progress')
    : act('start', {
        url: $('url').value,
        ids: ids(),
        preview: match() ? loaded : null,
        options: settings.options(),
      })
$('erase').onclick = () => {
  if (confirm('确认清除本机记录和文档预览？平台中的内容不会被删除。')) act('clear')
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (!b) return
  if (b.hasAttribute('data-close')) b.closest('dialog').close()
  if (b.hasAttribute('data-retry')) {
    const options =
      match() && data.job.url === data.article.url && settings.changed() ? settings.options() : undefined
    act('retry', { id: b.dataset.retry, job: data.job.id, preview: data.article?.id, options })
  }
  if (b.dataset.focus) act('focus', { id: b.dataset.focus })
  if (b.id === 'stop') act('stop')
})
for (const id of ['phone', 'desktop'])
  $(id).onclick = () => {
    $('reader').classList.toggle('mobile', id === 'phone')
    for (const mode of ['phone', 'desktop']) $(mode).setAttribute('aria-pressed', id === mode)
  }
$('top').onclick = () => ($('reader').scrollTop = 0)
$('expand').onclick = () => {
  const full = $('preview').classList.toggle('full')
  $('expand').innerHTML = icon(full ? 'minimize-2' : 'maximize-2')
  $('expand').title = full ? '退出全屏' : '全屏预览'
  $('expand').setAttribute('aria-label', $('expand').title)
  paintIcons()
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('preview').classList.contains('full')) $('expand').click()
})
$('copy').onclick = async () => {
  const body = $('article').cloneNode(true)
  body.querySelector('h1').remove()
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([body.innerHTML], { type: 'text/html' }),
        'text/plain': new Blob([Array.from(body.children, (n) => n.textContent).join('\n')], {
          type: 'text/plain',
        }),
      }),
    ])
    toast('已复制正文，粘贴后请检查平台是否接收了图片。')
  } catch {
    toast('复制失败，请允许剪贴板权限或导出图文。')
  }
}
$('save').onclick = () => {
  const html =
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' +
    esc(data.article.title) +
    '</title><style>body{max-width:850px;margin:35px auto;padding:0 24px;color:#1f2329;font:16px/1.625 "Microsoft Yahei",sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}figure{margin:16px 0}table{border-collapse:collapse}</style>' +
    $('article').outerHTML +
    '</html>'
  const a = document.createElement('a')
  a.download = data.article.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 90) + '.html'
  a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 3000)
}
settings.init()
paintIcons()
sync()
