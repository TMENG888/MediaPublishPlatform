;(() => {
  const counts = {
    reads: '阅读量',
    likes: '赞同 / 点赞',
    comments: '评论',
    saves: '收藏',
    shares: '分享',
    impressions: '展现',
  }
  const metrics = {
    ...counts,
    swipe: '划走率',
    recommendationCtr: '推荐页点击率',
    coverCtr: '封面点击率',
    detailCtr: '详情页进入率',
    expansionRate: '文案展开率',
    packagingScore: '标题与封面合评',
    completion: '完播 / 完读率',
    saveRate: '收藏率',
    likeRate: '点赞认同率',
    negativeRate: '不感兴趣率',
    duration: '平均阅读 / 观看时长',
    impactScore: '影响力',
    interestScore: '兴趣值',
    valueScore: '内容价值',
    discussionScore: '议论效应',
  }
  const sections = {
    流量: ['reads', 'impressions', 'shares'],
    留存: ['swipe', 'recommendationCtr', 'coverCtr', 'detailCtr', 'expansionRate', 'packagingScore'],
    作品价值: [
      'impactScore',
      'interestScore',
      'valueScore',
      'completion',
      'saveRate',
      'likeRate',
      'negativeRate',
      'duration',
      'likes',
      'saves',
    ],
    议论效应: ['comments', 'discussionScore'],
  }
  const guidance = {
    reads: '平台直报或按展开率、详情页进入率估算。估算值标为「约」。',
    packagingScore: '划走率越低、推荐页点击率越高，标题与封面合评分越高。',
    impactScore: '完播或完读率与收藏率的同类百分位等权计算。',
    interestScore: '点赞认同率与不感兴趣率的同类百分位等权计算，不感兴趣率越低越好。',
    valueScore: '按平均阅读或观看时长在同类作品中的位置计算。',
    discussionScore: '按评论量在同类作品中的位置计算，发布时间不同会影响结果。',
    swipe: '越低越好。可结合推荐页点击率检查标题、封面与内容开头是否一致。',
    recommendationCtr: '越高越好。这个指标取决于推荐场景和受众，也受标题、封面影响。',
    coverCtr: '平台直接提供的封面点击率。',
    detailCtr: '用户进入作品详情页的比例，沿用平台的入口定义。',
    expansionRate: '用户展开图文文案的比例。',
    duration: '图文与视频的时长分开评估，平台可用的时间范围可能不同。',
  }
  const colors = {
    wechat: '#079568',
    zhihu: '#1c64e9',
    bilibili: '#12a1c8',
    juejin: '#3476bb',
    csdn: '#c15346',
    xiaohongshu: '#dc4269',
    douyin: '#34384f',
    channels: '#ae6a1b',
  }
  const kinds = { article: '图文', note: '笔记', video: '视频', unknown: '' }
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
  const percentage = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 })
  const display = (metric) => {
    if (!metric) return '—'
    const value =
      metric.unit === 'rate'
        ? percentage.format(metric.n)
        : formatter.format(metric.n) + ({ seconds: ' 秒', score: ' 分' }[metric.unit] || '')
    return (metric.approximate ? '约 ' : '') + value
  }
  const pageSize = 20
  let model,
    timer,
    pagination = 0,
    pending = false,
    reading = false
  let metricSection = '流量',
    trafficDays = 30
  let selectedId = '',
    anchorWork = '',
    pickerLimit = 36,
    pickerRender = ''

  function options(element, choices) {
    const previous = element.value
    element.replaceChildren(...choices.map(([value, text]) => new Option(text, value)))
    if (choices.some(([key]) => key === previous)) element.value = previous
  }
  const byPlatform = (id) => model.platforms.find((item) => item.id === id)
  const currentGroup = () => model?.groups.find((group) => group.id === selectedId)
  const includesWork = (group, key) => (group.variants || group.keys).includes(key)
  const selectedWorks = () => {
    const keys = new Set(currentGroup()?.keys || [])
    return model.works.filter((work) => keys.has(work.key))
  }
  const day = (offset) =>
    new Date(Date.now() + 8 * 3600000 - offset * 86400000).toISOString().slice(0, 10)
  const metricSum = (works, key) => {
    const values = works.map((work) => work.metrics[key]).filter(Boolean)
    return values.length
      ? {
          n: values.reduce((sum, value) => sum + value.n, 0),
          approximate: values.some((value) => value.approximate),
          coverage: values.length,
        }
      : null
  }
  function trafficChange(work, days) {
    const history = work.traffic || []
    const end = history.at(-1)
    if (!end?.comparable || end.basis !== work.metrics.reads?.basis) return null
    const before = new Date(Date.parse(end.day) - days * 86400000).toISOString().slice(0, 10)
    const start = history.find(
      (point) => point.day === before && point.comparable && point.basis === end.basis,
    )
    if (!start) return null
    return { n: end.n - start.n, end: end.day, estimated: end.estimated }
  }
  const delta = (n, estimated) => (estimated ? '约 ' : '') + (n > 0 ? '+' : '') + formatter.format(n)
  const shortDay = (value) => value.slice(5).replace('-', '/')
  function trafficSpark(work, platform) {
    if (!work?.metrics.reads) return ''
    const data = (work.traffic || []).filter(
      (x) => x.day >= day(30) && x.comparable && x.basis === work.metrics.reads.basis,
    )
    if (data.length < 2) return '<p class="insights-flat-trend">等待更多采样</p>'
    const low = Math.min(...data.map((x) => x.n)),
      high = Math.max(...data.map((x) => x.n))
    const time = (s) => Date.parse(s) / 86400000
    const start = time(data[0].day),
      length = Math.max(1, time(data.at(-1).day) - start)
    const points = data.map((x) => [
      2 + (116 * (time(x.day) - start)) / length,
      high === low ? 15 : 26 - (22 * (x.n - low)) / (high - low),
    ])
    let lines = ''
    for (let i = 1; i < points.length; i++) {
      if (time(data[i].day) - time(data[i - 1].day) === 1)
        lines +=
          '<line x1="' +
          points[i - 1][0] +
          '" y1="' +
          points[i - 1][1] +
          '" x2="' +
          points[i][0] +
          '" y2="' +
          points[i][1] +
          '"/>'
    }
    return (
      '<svg class="insights-spark" viewBox="0 0 120 31" aria-label="' +
      esc(platform.name) +
      '作品流量采样趋势" role="img" fill="none"><g stroke="' +
      colors[platform.id] +
      '" stroke-width="1.7">' +
      lines +
      points.map(([x, y]) => '<circle cx="' + x + '" cy="' + y + '" r="1.4"/>').join('') +
      '</g></svg>'
    )
  }
  function renderTraffic() {
    const works = selectedWorks()
    const available = works.filter((work) => work.metrics.reads)
    const total = metricSum(works, 'reads')
    const newest = available
      .map((work) => work.traffic?.at(-1)?.day)
      .filter(Boolean)
      .sort()
      .at(-1)
    const changes = [1, 7, 30].flatMap((days) => {
      const got = available
        .map((work) => trafficChange(work, days))
        .filter((entry) => entry && entry.end === newest)
      if (!got.length) return []
      const change = got.reduce((sum, entry) => sum + entry.n, 0)
      return (
        '<span title="截至 ' +
        newest +
        '，覆盖 ' +
        got.length +
        ' 个平台">' +
        days +
        ' 天 <strong>' +
        delta(
          change,
          got.some((entry) => entry.estimated),
        ) +
        '</strong></span>'
      )
    })
    $('trafficSummary').innerHTML =
      '<div class="insights-big">' +
      display(total) +
      '</div><p class="insights-muted">覆盖 ' +
      available.length +
      ' / ' +
      works.length +
      ' 个已收录平台 · 累计阅读量</p>' +
      (changes.length ? '<div class="insights-traffic-changes">' + changes.join('') + '</div>' : '')
    const series = []
    for (let offset = trafficDays - 1; offset >= 0; offset--) {
      const until = day(offset)
      const from = day(offset + 1)
      const values = available.flatMap((work) => {
        const history = work.traffic || []
        const high = history.find((point) => point.day === until && point.comparable)
        const low = history.find((point) => point.day === from && point.comparable)
        const p = byPlatform(work.platform)
        return high && low && high.basis === low.basis
          ? [{ label: p.name, id: p.id, n: high.n - low.n, estimated: high.estimated }]
          : []
      })
      series.push({ day: until, values })
    }
    const defined = series.filter((item) => item.values.length)
    if (!defined.length) {
      $('trafficChart').innerHTML =
        '<p class="insights-empty insights-trend-empty">有两个相邻日期的流量快照后，会显示每日阅读量变化。</p>'
      return
    }
    const max = Math.max(
      1,
      ...defined.map(({ values }) =>
        Math.max(
          values.filter((x) => x.n > 0).reduce((s, x) => s + x.n, 0),
          values.filter((x) => x.n < 0).reduce((s, x) => s - x.n, 0),
        ),
      ),
    )
    const unit = 420 / series.length
    const x = (i) => i * unit + unit / 2 + 10
    const axis = 58
    const labels = new Set([0, Math.floor(series.length / 2), series.length - 1])
    const chart = series
      .map(({ day, values }, i) => {
        const title = esc(
          shortDay(day) +
            (values.length
              ? ' · ' + values.map((v) => v.label + ' ' + delta(v.n, v.estimated)).join('，')
              : ' · 无相邻记录'),
        )
        let up = axis,
          down = axis
        const bar = values
          .filter((v) => v.n)
          .map((v) => {
            const height = Math.max(1, (Math.abs(v.n) / max) * 47)
            const y = v.n > 0 ? (up -= height) : down
            if (v.n < 0) down += height
            return (
              '<rect x="' +
              (x(i) - unit * 0.3) +
              '" y="' +
              y +
              '" width="' +
              unit * 0.6 +
              '" height="' +
              height +
              '" rx="1.5" fill="' +
              colors[v.id] +
              '"/>'
            )
          })
          .join('')
        const zero =
          !bar && values.length
            ? '<circle cx="' + x(i) + '" cy="' + axis + '" r="2" fill="#506a60"/>'
            : ''
        return (
          '<g><title>' +
          title +
          '</title>' +
          bar +
          zero +
          (labels.has(i) ? '<text x="' + x(i) + '" y="128">' + shortDay(day) + '</text>' : '') +
          '</g>'
        )
      })
      .join('')
    const legend = model.platforms.filter((p) =>
      defined.some(({ values }) => values.some((v) => v.id === p.id)),
    )
    $('trafficChart').innerHTML =
      '<div class="insights-chart-meta"><strong>每日流量变化</strong><span>近 ' +
      trafficDays +
      ' 天 · ' +
      defined.length +
      ' 天有数据</span></div>' +
      '<svg class="insights-traffic-chart" viewBox="0 0 440 135" role="img" aria-label="每个平台相邻日期的作品流量变化">' +
      '<path d="M10 58H430" stroke="#c8d4d9"/>' +
      chart +
      '</svg><p class="insights-chart-legend">' +
      legend
        .map((p) => '<span><i style="background:' + colors[p.id] + '"></i>' + esc(p.name) + '</span>')
        .join('') +
      '</p><details class="insights-trend-data"><summary>查看每日数值</summary>' +
      defined
        .map(
          ({ day, values }) =>
            '<p>' +
            shortDay(day) +
            ' · ' +
            values.map((v) => esc(v.label) + ' ' + delta(v.n, v.estimated)).join('，') +
            '</p>',
        )
        .join('') +
      '</details>'
  }
  function renderFeatured() {
    const group = currentGroup(),
      works = selectedWorks()
    if (!group) {
      $('compareWork').querySelector('span').textContent = '等待同步'
      $('featuredWork').innerHTML = '<p class="insights-empty">同步后可查看作品在各平台的表现。</p>'
      return
    }
    $('compareWork').querySelector('span').textContent = group.title
    $('compareWork').title = group.title
    const traffic = metricSum(works, 'reads')
    const impressions = metricSum(works, 'impressions')
    const comments = metricSum(works, 'comments')
    const summary = [
      ['阅读量', traffic],
      ['展现', impressions],
      ['评论', comments],
    ]
    $('featuredWork').innerHTML =
      '<div class="insights-feature-body"><div class="insights-title-preview">' +
      '<span><i data-i="file-text"></i>作品标题</span><strong>' +
      esc(group.title) +
      '</strong></div>' +
      '<div class="insights-feature-info"><p><strong>' +
      group.keys.length +
      ' 个平台</strong><span>已收录</span></p><ul>' +
      works
        .map((work) => {
          const p = byPlatform(work.platform)
          return (
            '<li>' +
            logo(p.id) +
            '<span>' +
            esc(p.name) +
            '</span><b>' +
            display(work.metrics.reads) +
            '</b></li>'
          )
        })
        .join('') +
      '</ul></div></div><div class="insights-feature-totals">' +
      summary
        .map(
          ([name, value]) =>
            '<div><span>' +
            name +
            '</span><strong>' +
            display(value) +
            '</strong><small>' +
            (value ? '覆盖 ' + value.coverage + '/' + works.length + ' 平台' : '无可用指标') +
            '</small></div>',
        )
        .join('') +
      '</div>'
    paintIcons()
  }
  const normalizedSearch = (value) =>
    value
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\p{P}\s]/gu, '')
  const titleSegments = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' })
  function previewTitle(title) {
    let count = 0
    for (const { index } of titleSegments.segment(title)) {
      if (count === 50) return title.slice(0, index).trimEnd() + '…'
      count++
    }
    return title
  }
  const chinaOffset = 8 * 3600000
  const dayMs = 86400000
  const weekdays = '日一二三四五六'
  function timeOfDay(clock) {
    const [hour, minute, second] = clock.map((value) => Number(value ?? 0))
    return hour < 24 && minute < 60 && second < 60 ? (hour * 3600 + minute * 60 + second) * 1000 : NaN
  }
  function publicationDate({ date, at }) {
    const text = (date || '').trim().normalize('NFKC')
    const calendar =
      /^(?:(\d{4})(?:年|[-/.]))?(\d{1,2})(?:月|[-/.])(\d{1,2})日?(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(text)
    const relative =
      /^(今天|昨天|前天|(?:星期|周)[日天一二三四五六])(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(text)
    const captured = new Date(Number.isFinite(at) ? at + chinaOffset : NaN)
    const captureYear = captured.getUTCFullYear()

    if (calendar) {
      const [, year, month, day, ...clock] = calendar
      const m = Number(month) - 1
      const d = Number(day)
      const y = Number(year) || captureYear
      const time = timeOfDay(clock)
      const thisYear = Date.UTC(y, m, d) + time
      const resolvedYear = !year && thisYear > captured.getTime() ? y - 1 : y
      const resolved = new Date(Date.UTC(resolvedYear, m, d) + time)
      if (
        resolved.getUTCFullYear() === resolvedYear &&
        resolved.getUTCMonth() === m &&
        resolved.getUTCDate() === d
      ) {
        return resolved.getTime() - chinaOffset
      }
    }
    if (relative && Number.isFinite(captureYear)) {
      const [, label, ...clock] = relative
      const midnight = Date.UTC(captureYear, captured.getUTCMonth(), captured.getUTCDate())
      const time = timeOfDay(clock)
      const offset = ['今天', '昨天', '前天'].indexOf(label)
      if (offset >= 0) return midnight - offset * dayMs + time - chinaOffset
      const weekday = weekdays.indexOf(label.at(-1).replace('天', '日'))
      const daysAgo = (captured.getUTCDay() - weekday + 7) % 7
      const candidate = midnight - daysAgo * dayMs + time
      return candidate - (candidate > captured.getTime() ? 7 * dayMs : 0) - chinaOffset
    }
    return NaN
  }
  function chooseGroup(group, anchor = group?.keys[0]) {
    if (!group) return
    selectedId = group.id
    anchorWork = anchor
    renderWorkFocus()
  }
  function renderPicker() {
    if (!model || !$('workPickerDialog').open) return
    const search = normalizedSearch($('pickerQuery').value)
    const lookup = new Map(model.works.map((work) => [work.key, work]))
    const dates = new Map(model.works.map((work) => [work.key, publicationDate(work)]))
    const entries = model.groups
      .map((group) => {
        const keys = group.variants || group.keys
        const versions = keys.map((key) => lookup.get(key)).filter(Boolean)
        const firstPublished = Math.min(...keys.map((key) => dates.get(key)).filter(Number.isFinite))
        return { group, versions, firstPublished: Number.isFinite(firstPublished) ? firstPublished : -Infinity }
      })
      .filter(
        ({ group, versions }) =>
          !search ||
          [group.title, ...versions.map((work) => work.title)].some((title) =>
            normalizedSearch(title).includes(search),
          ),
      )
      .sort((a, b) => b.firstPublished - a.firstPublished)
    const matching = model.matching || {}
    const merged = model.groups.filter((group) => group.basis === 'ai').length
    $('matchWorks').disabled = model.busy || pending || !matching.enabled || model.works.length < 2
    $('matchWorks').querySelector('span').textContent = matching.running ? '正在归类…' : 'DeepSeek 归类'
    $('pickerStatus').textContent =
      matching.error ||
      (matching.running
        ? '正在识别不同平台上的同一作品。'
        : entries.length +
          ' 个作品 · ' +
          merged +
          ' 组 DeepSeek 匹配' +
          (matching.enabled ? ' · 归类仅使用已收录标题和平台' : ' · 本机尚未配置 DeepSeek'))
    const visibleEntries = entries.slice(0, pickerLimit)
    const nextRender = JSON.stringify([
      pickerLimit,
      selectedId,
      entries.length,
      visibleEntries.map(({ group, versions, firstPublished }) => [
        group.id,
        group.title,
        firstPublished,
        versions.map((w) => [w.platform, w.cover]),
      ]),
    ])
    if (nextRender === pickerRender) return
    pickerRender = nextRender
    $('pickerGrid').innerHTML =
      visibleEntries
        .map(({ group, versions, firstPublished }) => {
          const image = versions.find((work) => work.cover)
          const platforms = [...new Set(versions.map((work) => work.platform))]
          const title = esc(previewTitle(group.title))
          const publishDay = Number.isFinite(firstPublished)
            ? new Date(firstPublished + chinaOffset).toISOString().slice(0, 10)
            : ''
          const cover = image
            ? '<img loading="lazy" referrerpolicy="no-referrer" src="' + esc(image.cover) + '" alt="">'
            : ''
          return (
            '<button type="button" class="work-tile" data-pick-group="' +
            esc(group.id) +
            '" aria-pressed="' +
            String(group.id === selectedId) +
            '"><span class="work-tile-cover">' +
            '<span class="work-tile-placeholder" aria-hidden="true"><i data-i="file-text"></i>' +
            title +
            '</span>' +
            cover +
            '<small>' +
            platforms.length +
            ' 个平台</small></span><strong title="' +
            esc(group.title) +
            '">' +
            title +
            '</strong>' +
            '<span class="work-tile-platforms">' +
            (publishDay ? '<time datetime="' + publishDay + '">' + publishDay + '</time> · ' : '') +
            platforms.map((id) => esc(byPlatform(id).name)).join(' · ') +
            '</span></button>'
          )
        })
        .join('') || '<p class="insights-empty">没有符合条件的作品。</p>'
    if (entries.length > pickerLimit)
      $('pickerGrid').insertAdjacentHTML(
        'beforeend',
        '<button class="secondary work-picker-more" type="button" data-picker-more>显示更多作品</button>',
      )
    paintIcons()
  }
  function renderNotes() {
    const works = selectedWorks()
    const rankBadge = (value) => (value >= 70 ? '靠前' : value <= 30 ? '靠后' : '居中')
    const note = (title, text, key) =>
      '<button type="button" data-metric-shortcut="' +
      key +
      '" class="insights-note"><strong>' +
      title +
      '</strong><span>' +
      esc(text) +
      '</span></button>'
    const reads = works
      .filter((w) => w.metrics.reads)
      .sort((a, b) => b.metrics.reads.n - a.metrics.reads.n)
    const traffic = reads[0]
    const make = (field, name, fallback) => {
      const ranked = works
        .filter((w) => w.metrics[field])
        .sort((a, b) => b.metrics[field].n - a.metrics[field].n)
      const work = ranked[0]
      return work
        ? byPlatform(work.platform).name +
            ' ' +
            name +
            ' ' +
            display(work.metrics[field]) +
            (work.metrics[field].unit === 'score'
              ? '，在该平台同类作品中' + rankBadge(work.metrics[field].n)
              : '')
        : fallback
    }
    let retention = make('packagingScore', '合评', '')
    if (!retention)
      retention = make(
        'recommendationCtr',
        '推荐页点击率',
        make('swipe', '划走率', '等待划走率和推荐页点击率。'),
      )
    const impact = make(
      'impactScore',
      '影响力',
      make('completion', '完播 / 完读', '等待完播或完读率与收藏率。'),
    )
    const interest = make(
      'interestScore',
      '兴趣值',
      make('negativeRate', '不感兴趣率', '兴趣值需要认同率和不感兴趣率。'),
    )
    const value = make(
      'valueScore',
      '内容价值',
      make('duration', '平均时长', '等待平台提供平均阅读或观看时长。'),
    )
    const discussion = make('comments', '评论量', '等待评论数据。')
    $('insightNotes').innerHTML =
      note(
        '流量',
        traffic
          ? byPlatform(traffic.platform).name +
              ' 的' +
              traffic.metrics.reads.label +
              '为 ' +
              display(traffic.metrics.reads) +
              '，是当前作品已提供数据中的最高值。'
          : '同步后查看各平台流量。',
        'reads',
      ) +
      note('标题与封面', retention, 'swipe') +
      note('作品影响力', impact, 'impactScore') +
      note('作品兴趣值', interest, 'interestScore') +
      note('内容价值', value, 'duration') +
      note('议论效应', discussion, 'comments')
  }
  function renderPlatforms() {
    const selected = new Map(selectedWorks().map((work) => [work.platform, work]))
    $('insightsPlatforms').innerHTML = model.platforms
      .map((p) => {
        const work = selected.get(p.id)
        const reads = work?.metrics.reads
        const growth = work && trafficChange(work, 7)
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
          display(reads) +
          '<small> ' +
          esc(reads?.label || '阅读量') +
          '</small></b>' +
          '<p class="insights-traffic-caption">' +
          (reads
            ? esc(reads.estimated ? reads.source : stamp(work.at) + ' 采集') +
              (growth ? ' · 7 天 ' + delta(growth.n, growth.estimated) : '')
            : work
              ? '暂无阅读量或估算所需数据'
              : '当前作品未关联') +
          '</p>' +
          trafficSpark(work, p) +
          '<p class="insights-platform-count">' +
          formatter.format(p.count) +
          ' 件作品</p><p>' +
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
    const unit = works.find((w) => w.metrics[key])?.metrics[key].unit
    const max =
      unit === 'rate'
        ? 1
        : unit === 'score'
          ? 100
          : Math.max(1, ...works.map((w) => w.metrics[key]?.n || 0))
    $('groupBasis').textContent =
      {
        manual: '手动关联',
        source: '按稿桥分发记录匹配',
        title: '按标题匹配，请核对是否为同一作品',
        ai: 'DeepSeek 识别 · 每个平台选用一条记录',
        single: '目前只有一个平台的记录，可手动关联其他平台。',
      }[group?.basis] || ''
    $('unlinkWorks').hidden = !['manual', 'ai'].includes(group?.basis)
    $('unlinkWorks').textContent = group?.basis === 'ai' ? '解除 AI 归类' : '解除手动关联'
    $('unlinkWorks').disabled = model.busy || pending
    $('syncDetails').disabled = model.busy || pending || !works.length
    $('metricNote').textContent = works.length
      ? [
          guidance[key],
          names.size > 1 ? '每条数据保留原口径。' : '',
          '「—」表示缺少该指标或同类样本不足。',
        ]
          .filter(Boolean)
          .join(' ')
      : ''
    $('compareChart').innerHTML = works.length
      ? works
          .map((w) => {
            const metric = w.metrics[key]
            const platform = byPlatform(w.platform)
            const rank = w.ranks?.[key]
            const relative = rank
              ? (rank.n >= 70 ? '同类靠前' : rank.n <= 30 ? '同类靠后' : '同类居中') +
                ' · ' +
                rank.n +
                ' 分'
              : ''
            const detail = [
              metric?.source || metric?.label,
              relative,
              metric?.at ? '采集 ' + stamp(metric.at) : '',
            ]
              .filter(Boolean)
              .join(' · ')
            return (
              '<div class="insights-chart-row"><span class="insights-compare-platform">' +
              esc(platform.name) +
              (kinds[w.kind] ? '<small>' + kinds[w.kind] + '</small>' : '') +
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
              (metric ? '<small>' + esc(detail) + '</small>' : '') +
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
            Object.keys(counts)
              .map((name) => {
                const metric = w.metrics[name]
                return (
                  '<td title="' +
                  esc(metric ? (metric.source || metric.label) + ' ' + metric.raw : '平台未提供') +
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
  function renderWorkFocus() {
    renderFeatured()
    renderNotes()
    renderTraffic()
    renderPlatforms()
    renderComparison()
  }
  function pickMetricSection(name, metric) {
    metricSection = name
    const keys = sections[name]
    options(
      $('compareMetric'),
      keys.map((key) => [key, metrics[key]]),
    )
    if (keys.includes(metric)) $('compareMetric').value = metric
    for (const button of $('metricSections').querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.section === name))
    }
    if (model) renderComparison()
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
    $('insightsStatus').textContent = model.matching?.running
      ? 'DeepSeek 正在识别同一作品。'
      : model.busy
        ? '同步进行中，' + queued + ' 个平台正在处理或等待。'
        : done
          ? model.works.length +
            ' 件已收录作品 · ' +
            model.groups.filter((g) => g.keys.length > 1).length +
            ' 组跨平台作品'
          : '首次同步时，请在各平台的创作者后台完成登录。'
    if (!currentGroup()) {
      const selected = model.groups.find((g) => includesWork(g, anchorWork)) || model.groups[0]
      selectedId = selected?.id || ''
      anchorWork =
        anchorWork && selected && includesWork(selected, anchorWork) ? anchorWork : selected?.keys[0]
    }
    $('compareWork').disabled = !model.groups.length
    options($('workPlatform'), [['', '全部平台'], ...model.platforms.map((p) => [p.id, p.name])])
    renderWorkFocus()
    renderWorks()
    renderPicker()
  }
  async function refresh(command) {
    if (command && pending) return false
    if (!command && reading) return false
    clearTimeout(timer)
    if (command) {
      pending = true
      if (model) render()
      if (command.op === 'details') $('syncDetails').textContent = '读取详情中…'
    } else reading = true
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
      if (command) {
        pending = false
        if (command.op === 'details') $('syncDetails').textContent = '同步作品详情'
      } else reading = false
      if (model && !$('insights').hidden) render()
      if (model?.busy && !$('insights').hidden) {
        clearTimeout(timer)
        timer = setTimeout(refresh, 950)
      }
    }
  }
  $('metricSections').innerHTML = Object.keys(sections)
    .map(
      (name) =>
        '<button type="button" data-section="' + name + '" aria-pressed="false">' + name + '</button>',
    )
    .join('')
  pickMetricSection(metricSection)
  $('insightsTab').onclick = () => {
    tab('insights')
    if (location.hash !== '#insights') history.replaceState(null, '', '#insights')
    void refresh()
  }
  $('syncInsights').onclick = () => refresh({ op: 'sync' })
  $('syncDetails').onclick = async () => {
    const keys = currentGroup()?.keys
    if (keys?.length && (await refresh({ op: 'details', keys }))) toast('已更新可读取的作品详情。')
  }
  $('measureGuide').onclick = () => openDialog('measureDialog')
  $('jumpComparison').onclick = () => {
    $('compareTitle').scrollIntoView({ block: 'start' })
    $('compareMetric').focus({ preventScroll: true })
  }
  $('metricSections').onclick = (event) => {
    const section = event.target.closest('button')?.dataset.section
    if (section) pickMetricSection(section)
  }
  $('insightNotes').onclick = (event) => {
    const key = event.target.closest('button')?.dataset.metricShortcut
    if (!key) return
    pickMetricSection(
      Object.keys(sections).find((name) => sections[name].includes(key)),
      key,
    )
    $('jumpComparison').click()
  }
  document.querySelector('.insights-period').onclick = (event) => {
    const button = event.target.closest('button')
    if (!model || !button?.dataset.days) return
    trafficDays = Number(button.dataset.days)
    for (const item of button.parentElement.querySelectorAll('button'))
      item.setAttribute('aria-pressed', String(item === button))
    renderTraffic()
  }
  $('insightsPlatforms').onclick = (event) => {
    const button = event.target.closest('button')
    if (button?.dataset.sync) void refresh({ op: 'sync', id: button.dataset.sync })
    if (button?.dataset.portal) void refresh({ op: 'focus', id: button.dataset.portal })
  }
  $('compareWork').onclick = () => {
    pickerLimit = 36
    $('pickerQuery').value = ''
    openDialog('workPickerDialog')
    renderPicker()
    $('pickerQuery').focus()
  }
  $('pickerQuery').oninput = () => {
    pickerLimit = 36
    renderPicker()
  }
  $('pickerGrid').onclick = (event) => {
    const button = event.target.closest('button')
    if (button?.hasAttribute('data-picker-more')) {
      pickerLimit += 36
      renderPicker()
      return
    }
    const group = model.groups.find((item) => item.id === button?.dataset.pickGroup)
    if (!group) return
    chooseGroup(group)
    $('workPickerDialog').close()
  }
  $('pickerGrid').addEventListener(
    'error',
    (event) => {
      if (event.target instanceof HTMLImageElement) event.target.hidden = true
    },
    true,
  )
  $('matchWorks').onclick = () => refresh({ op: 'match' })
  $('compareMetric').onchange = renderComparison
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
    chooseGroup(
      model.groups.find((group) => includesWork(group, key)),
      key,
    )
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
      chooseGroup(
        model.groups.find(
          (group) => group.basis === 'manual' && keys.every((key) => group.keys.includes(key)),
        ),
      )
      toast('已关联作品。')
    }
  }
  $('unlinkWorks').onclick = async () => {
    const group = currentGroup()
    if (['manual', 'ai'].includes(group?.basis) && (await refresh({ op: 'ungroup', id: group.id })))
      toast('已解除作品关联。')
  }
  if (location.hash === '#insights') $('insightsTab').click()
})()
