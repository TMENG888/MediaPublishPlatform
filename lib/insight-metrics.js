const advancedLabels = {
  swipe: /^(?:推荐页)?(?:划走率|划走比例)$/,
  recommendationCtr: /^(?:推荐页|推荐流|首页推荐)(?:内容)?点击率$/,
  coverCtr: /^封面点击率$/,
  detailCtr: /^详情(?:页)?进入率$/,
  expansionRate: /^(?:文案|正文)展开率$/,
  completion: /^(?:平均)?(?:完播率|完读率|阅读完成率|播放完成率)$/,
  saveRate: /^收藏率$/,
  likeRate: /^(?:点赞率|赞同率)$/,
  negativeRate: /^(?:不感兴趣率|不感兴趣比例)$/,
  duration: /^(?:平均|人均)(?:阅读|观看|播放|阅读停留)时长$/,
}

function advancedMetric(label, raw) {
  const key = Object.keys(advancedLabels).find((key) => advancedLabels[key].test(label))
  if (!key) return null
  const text = String(raw ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, '')
  if (key !== 'duration') {
    const percentage = /^(\d+(?:\.\d+)?)%$/.exec(text)
    if (!percentage || Number(percentage[1]) > 100) return null
    return [key, { n: Number(percentage[1]) / 100, raw: text, label, unit: 'rate' }]
  }
  const time =
    /^(?:(\d+(?:\.\d+)?)(?:小时|h))?(?:(\d+(?:\.\d+)?)(?:分钟|分|min|m))?(?:(\d+(?:\.\d+)?)(?:秒钟|秒|s))?$/i.exec(
      text,
    )
  const clock = /^(?:(\d+):)?(\d+):([0-5]\d)$/.exec(text)
  if (!(time && text) && !clock) return null
  const [hours, minutes, seconds] = (clock || time).slice(1).map((v) => Number(v) || 0)
  const n = hours * 3600 + minutes * 60 + seconds
  return Number.isFinite(n) ? [key, { n, raw: text, label, unit: 'seconds' }] : null
}

function workKind(work) {
  if (work.kind) return work.kind
  if (/\/video\//.test(work.url || '')) return 'video'
  return ['wechat', 'zhihu', 'csdn', 'juejin'].includes(work.platform) ? 'article' : 'unknown'
}

function observedMetrics(work) {
  const metrics = { ...work.metrics }
  for (const [key, metric] of Object.entries(work.details || {})) {
    if (!metrics[key] || metric.at >= work.at) metrics[key] = metric
  }
  return metrics
}

const isPlayback = (label) => /^(?:播放|观看)/.test(label)

function readingMetric(work, metrics = observedMetrics(work)) {
  const count = metrics.views
  if (!count) return null
  if (!isPlayback(count.label)) {
    return {
      ...count,
      label: '阅读量',
      source: count.label,
      basis: 'direct:' + count.label,
      at: work.at,
    }
  }
  const keys =
    workKind(work) === 'note' ? ['expansionRate', 'detailCtr'] : ['detailCtr', 'expansionRate']
  const rate = keys
    .map((key) => metrics[key])
    .find(
      (metric) => metric?.unit === 'rate' && Number.isFinite(metric.n) && metric.n >= 0 && metric.n <= 1,
    )
  if (!rate) return null
  const n = Math.round(count.n * rate.n)
  const listAt = work.at
  const rateAt = rate.at ?? listAt
  const sameDay = Number.isFinite(listAt) && Number.isFinite(rateAt) && dayKey(listAt) === dayKey(rateAt)
  return {
    n,
    raw: String(n),
    label: '阅读量',
    approximate: true,
    source: '按' + rate.label + '估算',
    basis: 'estimated:' + count.label + ':' + rate.label,
    estimated: true,
    comparable: !count.approximate && !rate.approximate,
    at: sameDay ? Math.max(listAt, rateAt) : undefined,
  }
}

function standardized(work) {
  const metrics = observedMetrics(work)
  const reads = readingMetric(work, metrics)
  if (reads) metrics.reads = reads
  const views = metrics.views
  for (const [name, numerator] of [
    ['saveRate', 'saves'],
    ['likeRate', 'likes'],
  ]) {
    const count = metrics[numerator]
    if (!metrics[name] && views?.n > 0 && count && count.n <= views.n) {
      metrics[name] = {
        n: count.n / views.n,
        unit: 'rate',
        approximate: !!(count.approximate || views.approximate),
        label: count.label + ' ÷ ' + views.label,
        derived: true,
      }
    }
  }
  return metrics
}

const definitions = {
  packagingScore: ['swipe', 'recommendationCtr'],
  impactScore: ['completion', 'saveRate'],
  interestScore: ['likeRate', 'negativeRate'],
  valueScore: ['duration'],
  discussionScore: ['comments'],
}

function reviewWorks(works) {
  const rows = works.map((work) => ({
    ...work,
    kind: workKind(work),
    metrics: standardized(work),
    traffic: trafficHistory(work),
  }))
  const fields = [...new Set(Object.values(definitions).flat())]
  const cohorts = new Map()
  const cohortKey = (work, metric, key) =>
    [work.platform, work.kind, key, metric.label, !!metric.derived, metric.scope || ''].join('|')
  for (const work of rows) {
    if (work.kind === 'unknown') continue
    for (const key of fields) {
      const metric = work.metrics[key]
      if (!metric || metric.approximate) continue
      const cohort = cohortKey(work, metric, key)
      if (!cohorts.has(cohort)) cohorts.set(cohort, [])
      cohorts.get(cohort).push(metric.n)
    }
  }
  for (const work of rows) {
    const ranks = {}
    for (const key of fields) {
      const metric = work.metrics[key]
      if (!metric || metric.approximate || work.kind === 'unknown') continue
      const values = cohorts.get(cohortKey(work, metric, key))
      if (!values || values.length < 6) continue
      // Midrank of the other works. Lower swipe and negative feedback score higher.
      let lower = 0
      let equal = -1
      for (const value of values) {
        if (value < metric.n) lower++
        if (value === metric.n) equal++
      }
      const peers = values.length - 1
      const rank = (lower + equal / 2) / peers
      ranks[key] = {
        n: Math.round(100 * (['swipe', 'negativeRate'].includes(key) ? 1 - rank : rank)),
        peers,
      }
    }
    for (const [key, components] of Object.entries(definitions)) {
      const inputs = components.map((name) => ranks[name])
      if (inputs.every(Boolean))
        work.metrics[key] = {
          n: Math.round(inputs.reduce((sum, x) => sum + x.n, 0) / inputs.length),
          unit: 'score',
          label: '同平台同类百分位',
          peers: Math.min(...inputs.map((x) => x.peers)),
        }
    }
    work.ranks = ranks
  }
  return rows
}

function dayKey(at) {
  return new Date(at + 8 * 3600000).toISOString().slice(0, 10)
}
function recordTraffic(history, metric, at) {
  if (!metric || !Number.isFinite(at)) return history
  const day = dayKey(at)
  const cutoff = dayKey(at - 60 * 86400000)
  return [
    ...history.filter((entry) => entry.day >= cutoff && entry.day !== day),
    {
      n: metric.n,
      label: metric.label,
      basis: metric.basis,
      approximate: !!metric.approximate,
      estimated: !!metric.estimated,
      comparable: metric.comparable ?? !metric.approximate,
      day,
      at,
    },
  ].sort((a, b) => a.day.localeCompare(b.day))
}

function trafficHistory(work) {
  if (!work) return []
  const samples = (work.traffic || []).flatMap((sample) => {
    if (sample.basis) return [sample]
    if (!sample.label || isPlayback(sample.label)) return []
    return [
      { ...sample, label: '阅读量', basis: 'direct:' + sample.label, comparable: !sample.approximate },
    ]
  })
  const metric = readingMetric(work)
  if (!metric || (samples.length && samples.at(-1).at >= metric.at)) return samples
  return recordTraffic(samples, metric, metric.at)
}
module.exports = { advancedMetric, reviewWorks, dayKey, recordTraffic, trafficHistory, isPlayback }
