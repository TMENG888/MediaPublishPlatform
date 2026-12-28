;(() => {
  const metrics = {
    views: '阅读 / 播放',
    likes: '赞同 / 点赞',
    comments: '评论',
    saves: '收藏',
    shares: '分享',
    impressions: '展现',
  }
  const statuses = {
    idle: '未同步',
    queued: '等待同步',
    working: '同步中',
    ok: '已同步',
    partial: '部分同步',
    login: '待登录',
    error: '需检查',
  }
  const formatter = new Intl.NumberFormat('zh-CN')
  const date = new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  const stamp = (at) => (at ? date.format(at) : '—')
  const display = (metric) =>
    metric ? (metric.approximate ? '约 ' : '') + formatter.format(metric.n) : '—'
  const pageSize = 20
  let model,
    timer,
    pagination = 0,
    pending = false,
    reading = false

  function options(element, choices) {
    const previous = element.value
    element.replaceChildren(...choices.map(([value, text]) => new Option(text, value)))
    if (choices.some(([key]) => key === previous)) element.value = previous
  }
  const byPlatform = (id) => model.platforms.find((item) => item.id === id)
  const currentGroup = () => model?.groups.find((group) => group.id === $('compareWork').value)
  const selectedWorks = () => {
    const keys = new Set(currentGroup()?.keys || [])
    return model.works.filter((work) => keys.has(work.key))
  }
  function renderPlatforms() {
    $('insightsPlatforms').innerHTML = model.platforms
      .map((p) => {
        const detail =
          p.detail || (p.status === 'queued' ? '即将打开创作者后台。' : '点击同步读取作品列表。')
        const action =
          '<button class="link small" type="button" data-sync="' +
          esc(p.id) +
          '"' +
          (model.busy || pending ? ' disabled' : '') +
          '>' +
          (p.status === 'idle' ? '同步' : '重试') +
          '</button>'
        return (
          '<article class="insights-platform"><div class="insights-platform-head">' +
          logo(p.id) +
          '<strong>' +
          esc(p.name) +
          '</strong><span class="insights-platform-state" data-state="' +
          esc(p.status) +
          '">' +
          esc(statuses[p.status] || '') +
          '</span></div>' +
          '<b class="insights-number">' +
          formatter.format(p.count) +
          '<small> 件作品</small></b>' +
          '<p>' +
          esc(detail) +
          '</p><div class="insights-platform-foot">' +
          (p.at ? '<span>更新 ' + stamp(p.at) + '</span>' : '<span></span>') +
          action +
          (['login', 'error', 'partial'].includes(p.status) && p.open
            ? '<button class="link small" type="button" data-portal="' +
              esc(p.id) +
              '">打开后台</button>'
            : '') +
          '</div></article>'
        )
      })
      .join('')
    paintIcons()
  }
  function renderComparison() {
    const group = currentGroup()
    const works = selectedWorks()
    const key = $('compareMetric').value
    const names = new Set(works.map((w) => w.metrics[key]?.label).filter(Boolean))
    const max = Math.max(1, ...works.map((w) => w.metrics[key]?.n || 0))
    $('groupBasis').textContent =
      {
        manual: '手动关联',
        source: '按稿桥分发记录匹配',
        title: '按标题匹配，请核对是否为同一作品',
        single: '目前只有一个平台的记录，可手动关联其他平台。',
      }[group?.basis] || ''
    $('unlinkWorks').hidden = group?.basis !== 'manual'
    $('unlinkWorks').disabled = model.busy || pending
    $('metricNote').textContent = works.length
      ? names.size > 1
        ? '各平台统计口径可能不同。每条数据旁标出了后台原指标。'
        : '「—」表示平台未提供该指标。'
      : ''
    $('compareChart').innerHTML = works.length
      ? works
          .map((w) => {
            const metric = w.metrics[key]
            const platform = byPlatform(w.platform)
            return (
              '<div class="insights-chart-row"><span>' +
              esc(platform.name) +
              '</span>' +
              (metric
                ? '<meter min="0" max="' +
                  max +
                  '" value="' +
                  metric.n +
                  '" aria-label="' +
                  esc(platform.name + ' ' + metric.label) +
                  '"></meter>'
                : '<span class="insights-empty-bar"></span>') +
              '<span class="insights-chart-value"><strong>' +
              display(metric) +
              '</strong>' +
              (metric ? '<small>' + esc(metric.label) + '</small>' : '') +
              '</span></div>'
            )
          })
          .join('')
      : '<p class="insights-empty">同步作品后，即可选择作品查看对比。</p>'
  }
  function renderWorks() {
    const platform = $('workPlatform').value
    const query = $('workQuery').value.normalize('NFKC').toLowerCase().trim()
    const works = model.works.filter(
      (w) =>
        (!platform || w.platform === platform) &&
        (!query || w.title.normalize('NFKC').toLowerCase().includes(query)),
    )
    const pages = Math.max(1, Math.ceil(works.length / pageSize))
    pagination = Math.min(pagination, pages - 1)
    $('worksCount').textContent = '共 ' + formatter.format(works.length) + ' 件'
    $('worksPrev').disabled = pagination === 0
    $('worksNext').disabled = pagination + 1 === pages
    $('worksPage').textContent = pagination + 1 + ' / ' + pages
    $('worksRows').innerHTML =
      works
        .slice(pagination * pageSize, (pagination + 1) * pageSize)
        .map(
          (w) =>
            '<tr><td><button class="insights-work-title" type="button" data-compare="' +
            esc(w.key) +
            '">' +
            esc(w.title) +
            '</button>' +
            (w.url
              ? '<a class="insights-work-link" target="_blank" rel="noopener noreferrer" href="' +
                esc(w.url) +
                '">打开作品</a>'
              : '') +
            '</td><td>' +
            esc(byPlatform(w.platform).name) +
            '</td>' +
            Object.keys(metrics)
              .map((name) => {
                const metric = w.metrics[name]
                return (
                  '<td title="' +
                  esc(metric ? metric.label + ' ' + metric.raw : '平台未提供') +
                  '">' +
                  display(metric) +
                  '</td>'
                )
              })
              .join('') +
            '<td>' +
            stamp(w.at) +
            '</td></tr>',
        )
        .join('') || '<tr><td colspan="9" class="insights-empty">暂无符合条件的作品。</td></tr>'
  }
  function render() {
    const done = model.platforms.filter((p) =>
      ['login', 'partial', 'error', 'ok'].includes(p.status),
    ).length
    const queued = model.platforms.filter((p) => ['queued', 'working'].includes(p.status)).length
    $('syncInsights').disabled = model.busy || pending
    $('syncInsights').querySelector('span').textContent = model.busy ? '同步中…' : '一键同步'
    $('linkWorks').disabled =
      model.busy || pending || new Set(model.works.map((work) => work.platform)).size < 2
    $('insightsStatus').textContent = model.busy
      ? '同步进行中，' + queued + ' 个平台正在处理或等待。'
      : done
        ? model.works.length +
          ' 件已收录作品 · ' +
          model.groups.filter((g) => g.keys.length > 1).length +
          ' 组跨平台作品'
        : '首次同步时，请在各平台的创作者后台完成登录。'
    renderPlatforms()
    options(
      $('compareWork'),
      model.groups.length
        ? model.groups.map((g) => [
            g.id,
            g.title + (g.keys.length > 1 ? '（' + g.keys.length + ' 个平台）' : ''),
          ])
        : [['', '等待同步']],
    )
    options($('workPlatform'), [['', '全部平台'], ...model.platforms.map((p) => [p.id, p.name])])
    renderComparison()
    renderWorks()
  }
  async function refresh(command) {
    if (command && pending) return false
    if (!command && reading) return false
    clearTimeout(timer)
    if (command) pending = true
    else reading = true
    try {
      const res = await fetch(
        '/api/engagement',
        command
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(command),
            }
          : undefined,
      )
      const result = await res.json()
      if (!res.ok) throw Error(result.error || '读取互动数据失败。')
      if (!command && pending) return false
      model = result
      return true
    } catch (error) {
      if (command) toast(error.message)
      else if (!model) $('insightsStatus').textContent = '互动数据加载失败，请检查稿桥服务。'
      return false
    } finally {
      if (command) pending = false
      else reading = false
      if (model && !$('insights').hidden) render()
      if (model?.busy && !$('insights').hidden) {
        clearTimeout(timer)
        timer = setTimeout(refresh, 950)
      }
    }
  }
  options($('compareMetric'), Object.entries(metrics))
  $('insightsTab').onclick = () => {
    tab('insights')
    if (location.hash !== '#insights') history.replaceState(null, '', '#insights')
    void refresh()
  }
  $('syncInsights').onclick = () => refresh({ op: 'sync' })
  $('insightsPlatforms').onclick = (event) => {
    const button = event.target.closest('button')
    if (button?.dataset.sync) void refresh({ op: 'sync', id: button.dataset.sync })
    if (button?.dataset.portal) void refresh({ op: 'focus', id: button.dataset.portal })
  }
  $('compareWork').onchange = $('compareMetric').onchange = renderComparison
  $('workPlatform').onchange = $('workQuery').oninput = () => {
    if (!model) return
    pagination = 0
    renderWorks()
  }
  $('worksPrev').onclick = () => {
    pagination--
    renderWorks()
  }
  $('worksNext').onclick = () => {
    pagination++
    renderWorks()
  }
  $('worksRows').onclick = (event) => {
    const key = event.target.closest('button')?.dataset.compare
    if (!key) return
    $('compareWork').value = model.groups.find((group) => group.keys.includes(key)).id
    renderComparison()
    $('compareTitle').scrollIntoView({ block: 'center' })
    $('compareWork').focus({ preventScroll: true })
  }
  $('linkWorks').onclick = () => {
    const group = currentGroup()
    $('linkedTitle').value = group?.title.slice(0, 180) || ''
    $('linkChoices').replaceChildren()
    for (const platform of model.platforms.filter((p) => p.count)) {
      const label = document.createElement('label')
      const picker = document.createElement('select')
      options(picker, [
        ['', '不关联'],
        ...model.works
          .filter((work) => work.platform === platform.id)
          .map((work) => [work.key, work.title + (work.date ? ' · ' + work.date : '')]),
      ])
      picker.value = selectedWorks().find((work) => work.platform === platform.id)?.key || ''
      label.append(platform.name, picker)
      $('linkChoices').append(label)
    }
    openDialog('linkWorksDialog')
  }
  $('linkWorksForm').onsubmit = async (event) => {
    event.preventDefault()
    const keys = [...$('linkChoices').querySelectorAll('select')]
      .map((picker) => picker.value)
      .filter(Boolean)
    const title = $('linkedTitle').value
    if (await refresh({ op: 'group', keys, title })) {
      $('linkWorksDialog').close()
      $('compareWork').value = model.groups.find(
        (group) => group.basis === 'manual' && keys.every((key) => group.keys.includes(key)),
      ).id
      renderComparison()
      toast('已关联作品。')
    }
  }
  $('unlinkWorks').onclick = async () => {
    const group = currentGroup()
    if (group?.basis === 'manual' && (await refresh({ op: 'ungroup', id: group.id })))
      toast('已解除手动关联。')
  }
  if (location.hash === '#insights') $('insightsTab').click()
})()
