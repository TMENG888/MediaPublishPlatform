const { setTimeout: delay } = require('node:timers/promises')
const { advancedMetric } = require('./insight-metrics')

async function observeDouyin(page, readList, cleanTitle) {
  const requests = []
  function onResponse(response) {
    const url = new URL(response.url())
    if (
      url.origin !== 'https://creator.douyin.com' ||
      url.pathname !== '/janus/douyin/creator/pc/work_list' ||
      !response.ok()
    )
      return
    requests.push(
      response
        .json()
        .then((result) => (Array.isArray(result.items) ? result.items : []))
        .catch(() => []),
    )
  }
  page.on('response', onResponse)
  let result
  try {
    result = await readList()
  } finally {
    page.off('response', onResponse)
  }
  const response = await Promise.race([Promise.all(requests), delay(1800, [])])
  const known = new Map()
  for (const row of response.flat()) {
    if (!/^\d{10,30}$/.test(String(row.id)) || typeof row.description !== 'string') continue
    const key = cleanTitle(row.description)
    if (!key) continue
    if (!known.has(key)) known.set(key, new Map())
    known.get(key).set(row.id, row)
  }
  for (const work of result.works) {
    const byTitle = known.get(cleanTitle(work.title))
    if (byTitle?.size !== 1) continue
    const row = byTitle.values().next().value
    work.detailId = row.id
    work.kind = { 1: 'note', 2: 'video', 8: 'article' }[row.type] || work.kind
    // Private and processing entries use blank or placeholder figures in the list.
    if (!work.metrics.views || !row.metrics || !(Number(row.metrics.view_count) > 0)) continue
    const rateFields = {
      coverCtr: ['cover_click_rate', '封面点击率'],
      detailCtr: ['enter_detail_ratio', '详情页进入率'],
      expansionRate: ['description_spread_rate', '文案展开率'],
      completion:
        row.type === 8 ? ['long_article_finish_ratio', '完读率'] : ['completion_rate', '完播率'],
      saveRate: ['favorite_rate', '收藏率'],
      likeRate: ['like_rate', '点赞率'],
      negativeRate: ['dislike_rate', '不感兴趣率'],
    }
    for (const [key, [field, label]] of Object.entries(rateFields)) {
      const raw = String(row.metrics[field] ?? '')
      const n = Number(raw)
      if (/^\d+(?:\.\d+)?$/.test(raw) && n >= 0 && n <= 1 && !work.metrics[key])
        work.metrics[key] = { n, raw: String(Number((n * 100).toFixed(5))) + '%', label, unit: 'rate' }
    }
    const duration = String(row.metrics.avg_view_second ?? '')
    if (/^\d+(?:\.\d+)?$/.test(duration) && !work.metrics.duration)
      work.metrics.duration = {
        n: Number(duration),
        raw: duration + ' 秒',
        label: '平均观看时长',
        unit: 'seconds',
      }
  }
  return result
}

function visibleDetail() {
  const pattern =
    /^(推荐页点击率|推荐流点击率|封面点击率|详情(?:页)?进入率|(?:文案|正文)展开率|划走率|完播率|完读率|阅读完成率|收藏率|点赞率|赞同率|不感兴趣率|平均阅读时长|平均观看时长|平均播放时长)$/
  const raw =
    /^(?:\d+(?:\.\d+)?(?:\s*[%％]|\s*(?:秒钟?|分钟?))|\d+(?::\d{2}){1,2}|\d+分\s*\d+(?:\.\d+)?秒)$/
  const rows = []
  for (const node of document.querySelectorAll('dt,div,span,p')) {
    if (!node.getClientRects().length || !pattern.test(node.innerText.trim())) continue
    const label = node.innerText.trim()
    for (const box of [node.parentElement, node.parentElement?.parentElement]) {
      const lines = (box?.innerText || '')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
      if (lines[0] !== label || lines.length > 5) continue
      const value = lines.slice(1, lines[2] === '%' ? 3 : 2).join('')
      if (raw.test(value)) {
        rows.push([label, value])
        break
      }
    }
  }
  return rows
}

async function collectDetails(browser, work, cleanTitle) {
  let page
  let created = false
  try {
    if (work.platform === 'zhihu' && /^https:\/\/zhuanlan\.zhihu\.com\/p\/\d+$/.test(work.url)) {
      page = await browser.newPage()
      page.setDefaultTimeout(5000)
      created = true
      const id = new URL(work.url).pathname.split('/').pop()
      await page.goto('https://www.zhihu.com/creator/analytics/content-analysis/article/' + id, {
        waitUntil: 'domcontentloaded',
        timeout: 12000,
      })
      if (
        !new RegExp(
          '^https://www\\.zhihu\\.com/creator/analytics/(?:work|content-analysis)/article/' +
            id +
            '(?:[/?#]|$)',
        ).test(page.url())
      )
        return {}
    } else if (work.platform === 'douyin' && /^\d{10,30}$/.test(work.detailId || '')) {
      page = await browser.newPage()
      created = true
      const url = 'https://creator.douyin.com/creator-micro/work-management/work-detail/' + work.detailId
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 12000 })
      const loaded = new URL(page.url())
      if (loaded.origin + loaded.pathname !== url) return {}
    } else if (work.platform === 'douyin' || work.platform === 'wechat') {
      const url =
        work.platform === 'douyin'
          ? /^https:\/\/creator\.douyin\.com\/creator-micro\/work-management\/work-detail\/\d+/
          : /^https:\/\/mp\.weixin\.qq\.com\/misc\/appmsganalysis(?:[?#]|$)/
      const target = cleanTitle(work.title)
      for (const candidate of browser.pages().filter((p) => url.test(p.url()))) {
        const titles = await candidate
          .locator(
            work.platform === 'douyin'
              ? '[class*="creator-work-card__title-"]'
              : 'h1,h2,h3,[class*="appmsg-title"],[class*="appmsg_title"]',
          )
          .allInnerTexts()
          .catch(() => [])
        if (titles.some((title) => cleanTitle(title) === target)) {
          page = candidate
          break
        }
      }
    }
    if (!page) return {}
    for (let attempt = 0; attempt < (created ? 18 : 1); attempt++) {
      const rows = await page.evaluate(visibleDetail).catch(() => [])
      if (rows.length)
        return Object.fromEntries(
          rows
            .map(([label, raw]) => advancedMetric(label, raw))
            .filter(Boolean)
            .map(([key, metric]) => [key, { ...metric, at: Date.now(), scope: '作品详情' }]),
        )
      await delay(230)
    }
    return {}
  } finally {
    if (created) await page.close().catch(() => {})
  }
}

module.exports = { collectDetails, observeDouyin }
