const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const platforms = require('./platforms')
const { advancedMetric, reviewWorks, trafficHistory, isPlayback } = require('./insight-metrics')
const { collectDetails, observeDouyin } = require('./insight-source')
const { matchingKey, planMatches, identifyWorks, applyMatches } = require('./work-matching')

const coverHosts = [
  'qpic.cn',
  'zhimg.com',
  'hdslb.com',
  'byteimg.com',
  'csdnimg.cn',
  'douyinpic.com',
  'xhscdn.com',
  'qlogo.cn',
]

const portals = {
  wechat: ['https://mp.weixin.qq.com/', '.weui-desktop-mass-appmsg__bd_container'],
  zhihu: ['https://www.zhihu.com/creator/manage/creation/article', '.CreationManage-CreationCard'],
  bilibili: ['https://member.bilibili.com/opus/management/opus', '.opus-card'],
  juejin: ['https://juejin.cn/creator/content/article/essays', '.essay-list'],
  csdn: ['https://mp.csdn.net/mp_blog/manage/article', '.article-list-item-mp'],
  xiaohongshu: ['https://creator.xiaohongshu.com/new/note-manager', '.note-card, .note-list-item'],
  douyin: [
    'https://creator.douyin.com/creator-micro/content/manage',
    'article[class*="creator-work-card-"]',
  ],
  channels: ['https://channels.weixin.qq.com/platform/post/list', '.post-list-item, .video-list-item'],
}

const aliases = {
  views: /^(阅读人数|阅读量?|浏览量?|观看量?|观看人数|播放量?|播放次数)$/,
  likes: /^(点赞数?|点赞人数|获赞|赞同|喜欢)$/,
  comments: /^(评论数?|留言条数|留言)$/,
  saves: /^(收藏量?|收藏数)$/,
  shares: /^(分享量?|分享人数|转发量?)$/,
  impressions: /^(曝光量?|展现量?)$/,
}
function number(raw) {
  const value = String(raw ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/[,，\s]/g, '')
  const match = /^(\d+(?:\.\d+)?)([万亿wWkK])?(\+)?$/.exec(value)
  if (!match || (!match[2] && match[1].includes('.'))) return null
  const n = Math.round(
    Number(match[1]) * ({ 万: 1e4, 亿: 1e8, w: 1e4, k: 1e3 }[match[2]?.toLowerCase()] || 1),
  )
  return Number.isSafeInteger(n) ? { n, raw: value, approximate: !!(match[2] || match[3]) } : null
}
function publicLink(link, id) {
  const patterns = {
    wechat: /^mp\.weixin\.qq\.com\/s(?:\/|$)/,
    zhihu: /^zhuanlan\.zhihu\.com\/p\/\d+\/?$/,
    bilibili: /^(?:www\.bilibili\.com\/(?:read\/cv|opus\/|video\/)|t\.bilibili\.com\/\d)/,
    juejin: /^juejin\.cn\/post\/\d+\/?$/,
    csdn: /^blog\.csdn\.net\/[^/]+\/article\/details\/\d+\/?$/,
    douyin: /^www\.douyin\.com\/(?:video|note|article)\/\d+\/?$/,
    xiaohongshu: /^www\.xiaohongshu\.com\/(?:explore|discovery\/item)\//,
    channels: /^channels\.weixin\.qq\.com\/(?:p|s)\//,
  }
  try {
    const url = new URL(link)
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !patterns[id]?.test(url.host + url.pathname)
    )
      return ''
    const query = new URLSearchParams()
    if (id === 'wechat' && /^\/s\/?$/.test(url.pathname)) {
      for (const key of ['__biz', 'mid', 'idx', 'sn'])
        if (url.searchParams.has(key)) query.set(key, url.searchParams.get(key))
      if (!query.has('mid')) return ''
    }
    return url.origin + url.pathname.replace(/\/$/, '') + (query.size ? '?' + query : '')
  } catch {
    return ''
  }
}
function normalizeWork(id, row) {
  const title = String(row.title || '')
    .trim()
    .replace(/[\u200b\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 400)
  if (!title) return null
  const date = String(row.date || '')
    .trim()
    .slice(0, 50)
  const url = publicLink(row.link, id)
  const stable = url || (date && JSON.stringify([title, date]))
  if (!stable) return null
  const key = id + '-' + createHash('sha256').update(stable).digest('hex').slice(0, 24)
  const metrics = {}
  for (const [label, raw] of row.metrics || []) {
    const advanced = advancedMetric(label, raw)
    if (advanced) {
      if (!metrics[advanced[0]]) metrics[advanced[0]] = advanced[1]
      continue
    }
    const name = Object.keys(aliases).find((key) => aliases[key].test(label))
    const metric = number(raw)
    const replacePlayback =
      name === 'views' && metrics.views && isPlayback(metrics.views.label) && !isPlayback(label)
    if (name && metric && (!metrics[name] || replacePlayback)) metrics[name] = { ...metric, label }
  }
  let cover = ''
  try {
    const img = new URL(row.cover)
    if (
      img.protocol === 'https:' &&
      !img.port &&
      !img.username &&
      !img.password &&
      img.href.length < 2200 &&
      coverHosts.some((host) => img.hostname === host || img.hostname.endsWith('.' + host))
    ) {
      img.hash = ''
      cover = img.href
    }
  } catch {}
  return {
    key,
    platform: id,
    title,
    date,
    url,
    metrics,
    ...(cover && { cover }),
    ...(row.kind && { kind: row.kind }),
  }
}

// Extract from the creator's visible work cards. Navigation and evaluation
// stay within the logged-in browser; no publisher endpoints are called.
function readCards(cards, id) {
  const labels =
    /^(阅读人数|阅读量?|浏览量?|观看量?|观看人数|播放量?|播放次数|点赞数?|点赞人数|获赞|赞同|喜欢|评论数?|留言条数|留言|收藏量?|收藏数|分享量?|分享人数|转发量?|曝光量?|展现量?)$/
  const count = /^[\d,.，]+\s*[万亿kKwW]?\+?$/
  const advanced =
    /划走率|划走比例|点击率|详情(?:页)?进入率|(?:文案|正文)展开率|完播率|完读率|阅读完成率|播放完成率|收藏率|点赞率|赞同率|不感兴趣率|不感兴趣比例|(?:平均|人均).{0,5}时长/
  const isLabel = (label) => labels.test(label) || (label.length < 24 && advanced.test(label))
  const isValue = (value) =>
    count.test(value) ||
    /^\d+(?:\.\d+)?\s*[%％]$/.test(value) ||
    /^\d[\d.\s:小时分钟秒hms]+$/i.test(value)
  const tidy = (s) => (s || '').replace(/[\u200b\ufeff]/g, '').trim()
  return cards
    .filter((card) => card.getClientRects().length)
    .map((card) => {
      const get = (selector) => card.querySelector(selector)
      const txt = (selector) => tidy(get(selector)?.innerText)
      const metrics = []
      function add(label, value) {
        if (isLabel(label) && isValue(value)) metrics.push([label, value])
      }
      const pick = (selector) => Array.from(card.querySelectorAll(selector))
      let title, link, date, kind, cover
      const image = (root, selector) => {
        const el = root?.querySelector(selector)
        const inline = el?.style.backgroundImage.match(/^url\(["']?(.*?)["']?\)$/)?.[1]
        return el?.currentSrc || el?.src || inline
      }
      if (id === 'wechat') {
        const article = get('.weui-desktop-mass-appmsg__title')
        title = tidy(article?.innerText)
        link = article?.href
        const record = card.closest('.publish_hover_content')
        cover = image(record, '.weui-desktop-mass-appmsg__thumb img,.weui-desktop-mass-appmsg__thumb')
        date = tidy(record?.querySelector('.weui-desktop-mass__time')?.innerText)
        const status = tidy(record?.querySelector('.js_status')?.innerText)
        if (status && status !== '已发表') return { title, excluded: true }
        for (const box of pick('.weui-desktop-tooltip__wrp')) {
          const label = tidy(box.querySelector('.weui-desktop-tooltip')?.textContent)
          const value = tidy(box.querySelector('.weui-desktop-mass-media__data__inner')?.innerText)
          add(label, value)
        }
        kind = 'article'
      } else if (id === 'zhihu') {
        const article = get('a[href*="zhuanlan.zhihu.com/p/"]')
        title = txt('.CreationCardTitle-wrapper')
        link = article?.href
        date = tidy(article?.innerText).split('\n').at(-1)
        cover = image(card, '.CreationCardContent-text img,a[href*="zhuanlan.zhihu.com/p/"] img')
      } else if (id === 'bilibili') {
        title = txt('.opus-card-meta__title h3')
        date = txt('.opus-card-meta-status .ctime.is-success')
        if (!date) return null
        kind = txt('.opus-card-cover__tag') === '专栏' ? 'article' : 'note'
        cover = image(card, '.opus-card-cover img')
        const values = pick('.opus-card-meta-data > .view-stat .icon-text').map((e) => tidy(e.innerText))
        if (values.length === 5)
          ['浏览', '评论', '点赞', '收藏', '分享'].forEach((label, index) => add(label, values[index]))
      } else if (id === 'bilibiliVideo') {
        kind = 'video'
        const article = get('.meta-wrp a[href*="/video/BV"]')
        title = tidy(article?.innerText)
        link = article?.href
        date = txt('.meta-status').split('\n')[0]
        cover = image(card, 'a[href*="/video/BV"] img')
        for (const cell of pick('.view-stat[title]'))
          add(cell.getAttribute('title'), tidy(cell.innerText))
      } else if (id === 'juejin') {
        title = txt('.title')
        cover = image(card, '.cover img,img.cover')
        link = card.closest('a[href*="/post/"]')?.href
        const info = pick('.infos > *').map((e) => tidy(e.innerText))
        date = info[0]
        for (const cell of info.slice(1)) {
          const pair = /^([\d.,，]+\s*[万亿kKwW]?\+?)\s*(.+)$/.exec(cell)
          if (pair) add(pair[2], pair[1].trim())
        }
      } else if (id === 'csdn') {
        title = txt('.article-list-item-txt')
        link = get('a[href*="/article/details/"]')?.href
        cover = image(card, '.list-item-mp-left img,.list-item-mp-left')
        date = txt('.article-list-item-time')
        const header = Array.from(document.querySelectorAll('.article-list-item-active p'), (e) =>
          tidy(e.innerText),
        )
        const values = pick('.item-info-left .article-list-item-readComment').map((e) =>
          tidy(e.innerText),
        )
        if (header.slice(1, -1).length === values.length)
          header.slice(1, -1).forEach((label, index) => add(label, values[index]))
      } else if (id === 'douyin') {
        title = txt('[class*="creator-work-card__title-"]')
        date = tidy(get('[class*="creator-work-card__publish-"]')?.firstElementChild?.innerText)
        link = get('a[href*="www.douyin.com/"]')?.href
        cover = image(card, 'img[class*="creator-work-card__image"]')
        for (const e of pick('div[class^="metric-item-"]:has(> [class*="metric-label-"])')) {
          add(
            tidy(e.querySelector('[class*="metric-label-"]')?.innerText),
            tidy(e.querySelector('[class*="metric-value-"]')?.innerText),
          )
        }
        const metricLabels = pick('[class*="metric-label-"]').map((e) => tidy(e.innerText))
        if (metricLabels.includes('详情页进入率')) kind = 'article'
        else if (metricLabels.includes('划走率') || metricLabels.includes('平均浏览图片数'))
          kind = 'note'
        else if (metricLabels.includes('完播率')) kind = 'video'
      } else {
        title = txt('[class*="note-title"],[class*="post-title"],[class*="video-title"]')
        date = txt('time,[class*="publish-time"],[class*="create-time"]')
        link = get('a[href]')?.href
        cover = image(card, 'img[class*="cover"],[class*="cover"] img')
      }
      if (['zhihu', 'xiaohongshu', 'channels'].includes(id)) {
        for (const label of pick('span, div')) {
          if (label.children.length || !isLabel(tidy(label.innerText))) continue
          const sibling = [label.previousElementSibling, label.nextElementSibling].find(
            (el) => el && isValue(tidy(el.innerText)),
          )
          if (sibling) add(tidy(label.innerText), tidy(sibling.innerText))
        }
      }
      return { title, link, date, metrics, kind, cover }
    })
    .filter(Boolean)
}

const login =
  /\/login(?:[./]|$)|\/signin(?:[/?]|$)|扫码登录|登录视频号助手|请先登录|请完成安全验证|拖动滑块/
const empty = {
  xiaohongshu: /没有找到相关笔记/,
  channels: /暂无(?:发布作品|作品|视频)/,
}
function expectedCount(id, body) {
  const pattern = {
    wechat: /共发表了\s*(\d+)\s*次/,
    zhihu: /共\s*(\d+)\s*条内容/,
    bilibili: /已通过\s*(\d+)/,
    bilibiliVideo: /已发布\s*(\d+)/,
    csdn: /已发布\s*[(（]\s*(\d+)/,
    juejin: /已发布\s*[(（]\s*(\d+)/,
    douyin: /作品\s*[(（]\s*(\d+)/,
  }[id]
  const found = pattern?.exec(body)
  return found ? Number(found[1]) : null
}
async function advance(page, id, selector, heading) {
  const container = {
    wechat: '.weui-desktop-pagination',
    bilibili: '.vui_pagenation',
    bilibiliVideo: '[class*="pagination"],[class*="pagenation"]',
    csdn: '.el-pagination, .el_mcm-pagination, [aria-label="分页"]',
    juejin: '.byte-pagination, [aria-label="分页"]',
    xiaohongshu: '[class*="pagination"]',
    channels: '[class*="pagination"]',
  }[id]
  const area = container ? page.locator(container).filter({ visible: true }).first() : page
  const next = area
    .locator('a, button, [role="button"]')
    .filter({ hasText: /^\s*下一页\s*$/, visible: true })
    .first()
  const labeledNext = area
    .locator('button[title="下一页"],button[aria-label="下一页"],.btn-next')
    .filter({ visible: true })
    .first()
  const key = (await next.count()) ? next : labeledNext
  if (
    (await key.count()) &&
    (await key.isEnabled()) &&
    (await key.getAttribute('aria-disabled')) !== 'true'
  ) {
    try {
      await key.evaluate((button) => button.click(), null, { timeout: 2800 })
    } catch (error) {
      if (!/execution context was destroyed|cannot find context/i.test(error.message)) throw error
    }
  } else if (id === 'douyin' || id === 'zhihu' || id === 'xiaohongshu' || id === 'channels') {
    await page
      .locator(selector)
      .last()
      .evaluate(
        (row) => {
          row.scrollIntoView({ block: 'end' })
          for (let el = row.parentElement; el; el = el.parentElement) {
            if (
              /(auto|scroll)/.test(getComputedStyle(el).overflowY) &&
              el.scrollHeight > el.clientHeight
            )
              el.scrollTop = el.scrollHeight
          }
          window.scrollTo(0, document.documentElement.scrollHeight)
        },
        null,
        { timeout: 2500 },
      )
  } else return false
  for (let attempt = 0; attempt < 12; attempt++) {
    await delay(270)
    const rows = await page
      .locator(selector)
      .evaluateAll(readCards, id)
      .catch(() => [])
    if (rows.length && rows.map((x) => x.title).join('\n') !== heading) return true
  }
  return false
}

const zhihuPath = '/api/v4/creators/creations/v2/article'
function zhihuList(value) {
  const url = new URL(value, 'https://www.zhihu.com')
  return url.origin === 'https://www.zhihu.com' &&
    url.pathname === zhihuPath &&
    !url.username &&
    !url.password
    ? url.href
    : ''
}
async function readZhihu(page, first) {
  let response = await first
  if (!response?.ok()) return null
  const works = new Map()
  const requests = new Set([response.url()])
  let total = null
  let complete = false
  for (let batch = 0; batch < 100; batch++) {
    const payload = await response.json().catch(() => null)
    if (!Array.isArray(payload?.data) || !payload.paging) break
    total = Number.isSafeInteger(payload.paging.totals) ? payload.paging.totals : total
    for (const entry of payload.data) {
      if (entry.type !== 'article' || !/^\d+$/.test(String(entry.data?.id))) continue
      const record = entry.data
      const stats = entry.reaction || {}
      const work = normalizeWork('zhihu', {
        title: record.title,
        cover: record.new_thumbnail?.url || record.thumbnail,
        date:
          Number.isFinite(record.created_time) && record.created_time > 0
            ? new Date(record.created_time * 1000).toLocaleDateString('zh-CN', {
                timeZone: 'Asia/Shanghai',
              })
            : '',
        link: 'https://zhuanlan.zhihu.com/p/' + record.id,
        metrics: [
          ['阅读', stats.read_count],
          ['赞同', stats.vote_up_count],
          ['评论', stats.comment_count],
          ['收藏', stats.collect_count],
        ],
      })
      if (work) works.set(work.key, work)
    }
    if (payload.paging.is_end === true) {
      complete = total === null || works.size >= total
      break
    }
    const next = payload.paging.next && zhihuList(payload.paging.next)
    if (!next || requests.has(next) || new URL(page.url()).origin !== 'https://www.zhihu.com') break
    requests.add(next)
    // Follow the pagination link returned to the creator page using its same account session.
    response = await page.request.get(next, { timeout: 7000, maxRedirects: 0 }).catch(() => null)
    if (!response?.ok()) break
  }
  if (!works.size && !complete) return null
  return {
    status: complete ? 'ok' : 'partial',
    detail: complete ? '已同步 ' + works.size + ' 件作品。' : '知乎只返回了部分作品，已保留此前记录。',
    works: [...works.values()],
  }
}

async function collect(page, id) {
  if (id === 'douyin') return observeDouyin(page, () => collectList(page, id, portals[id]), cleanTitle)
  if (id !== 'bilibili') return collectList(page, id, portals[id])
  const articles = await collectList(page, id, portals[id])
  if (articles.status === 'login') return articles
  try {
    const clips = await collectList(page, 'bilibiliVideo', [
      'https://member.bilibili.com/platform/upload-manager/article',
      '.article-card',
    ])
    const works = [...articles.works, ...clips.works]
    const complete = articles.status === 'ok' && clips.status === 'ok'
    return {
      status: complete ? 'ok' : 'partial',
      detail:
        '已读取 ' +
        articles.works.length +
        ' 件图文和 ' +
        clips.works.length +
        ' 件视频。' +
        (complete ? '' : '部分记录未能核对。'),
      works,
    }
  } catch {
    return { ...articles, status: 'partial', detail: '已读取图文，视频管理暂时无法读取。' }
  }
}
async function collectList(page, id, portal) {
  const [start, selector] = portal
  const origin = new URL(start).origin
  const trusted = () => new URL(page.url()).origin === origin
  const parsed = () => page.locator(selector).evaluateAll(readCards, id)
  const zhihuResponse =
    id === 'zhihu'
      ? page.waitForResponse((r) => !!zhihuList(r.url()), { timeout: 10000 }).catch(() => null)
      : null
  const response = await page.goto(start, { waitUntil: 'domcontentloaded', timeout: 18000 })
  if (response && response.status() >= 400) throw Error('平台后台暂时无法访问。')
  let body = ''
  let rows = []
  let readyEmpty = false
  for (let attempt = 0; attempt < 28; attempt++) {
    if (page.isClosed()) throw Error('后台页面已关闭。')
    body = await page
      .locator('body')
      .innerText({ timeout: 3000 })
      .catch(() => '')
    if (login.test(new URL(page.url()).pathname) || login.test(body.slice(0, 1200)))
      return { status: 'login', detail: '请在打开的创作者后台登录或验证后重试。', works: [] }
    if (!trusted()) throw Error('平台跳转到其他地址，请检查登录。')
    if (id === 'wechat' && new URL(page.url()).pathname !== '/cgi-bin/appmsgpublish') {
      const link = await page
        .locator('a[href*="/cgi-bin/appmsgpublish"]')
        .first()
        .getAttribute('href', { timeout: 450 })
        .catch(() => '')
      if (link) {
        const next = new URL(link, origin)
        if (next.origin === origin && next.pathname === '/cgi-bin/appmsgpublish')
          await page.goto(next.href, { waitUntil: 'domcontentloaded', timeout: 14000 })
      }
    } else {
      rows = await parsed()
      if (rows.length) {
        if (zhihuResponse) {
          const result = await readZhihu(page, zhihuResponse)
          if (result) return result
        }
        break
      }
      if (
        attempt > 8 &&
        (expectedCount(id, body) === 0 || empty[id]?.test(body)) &&
        !(await page.locator(selector).count())
      ) {
        if (readyEmpty) return { status: 'ok', detail: '当前列表没有作品。', works: [] }
        readyEmpty = true
      }
    }
    await delay(330)
  }
  if (!rows.length) throw Error('未识别作品列表。请检查后台是否加载完成。')
  const works = new Map()
  const total = expectedCount(id, body)
  let unrecognized = 0
  let excluded = 0
  let exhausted = false
  for (let batch = 0; batch < 100; batch++) {
    if (!trusted()) throw Error('平台地址变化，已暂停同步。')
    let fresh = 0
    for (const row of rows) {
      if (row.excluded) {
        excluded++
        continue
      }
      const work = normalizeWork(id === 'bilibiliVideo' ? 'bilibili' : id, row)
      if (!work) {
        unrecognized++
        continue
      }
      if (!works.has(work.key)) fresh++
      works.set(work.key, work)
    }
    if (total !== null && works.size >= total && id !== 'wechat') {
      exhausted = true
      break
    }
    if (!fresh && batch > 0 && id !== 'wechat') break
    try {
      if (!(await advance(page, id, selector, rows.map((x) => x.title).join('\n')))) {
        exhausted = true
        break
      }
      rows = await parsed()
    } catch {
      break
    }
  }
  const available = Array.from(works.values())
  const lastWechatPage =
    id === 'wechat' &&
    (await page.locator('.weui-desktop-pagination').evaluateAll((elements) => {
      const bar = elements.find((element) => element.getClientRects().length)
      return (
        bar &&
        ![...bar.querySelectorAll('a,button')].some(
          (el) => el.innerText.trim() === '下一页' && el.getClientRects().length,
        )
      )
    }))
  const partial =
    unrecognized > 0 || !exhausted || (total !== null && works.size < total && !lastWechatPage)
  const hasMetrics = available.some((w) => Object.keys(w.metrics).length)
  if (!available.length && (partial || !lastWechatPage || !excluded))
    throw Error('作品列表已加载，但未识别到作品标识。')
  return {
    status: partial || !hasMetrics ? 'partial' : 'ok',
    detail: partial
      ? '读取了 ' +
        works.size +
        ' 件作品' +
        (total === null ? '' : '，后台显示 ' + total + ' 件') +
        '。部分记录未能核对。'
      : hasMetrics || !available.length
        ? '已同步 ' + works.size + ' 件作品。'
        : '已识别作品，后台未显示可读取的互动指标。',
    works: available,
  }
}

function cleanTitle(title) {
  return String(title)
    .normalize('NFKC')
    .toLowerCase()
    .split(/\s+#/u)[0]
    .replace(/\s+原创\s*$/u, '')
    .replace(/[\p{P}\p{Z}\s]/gu, '')
}

function groupWorks(works, history = [], manual = {}) {
  const aliases = new Map()
  const addAlias = (platform, title, document) => {
    const key = platform + ':' + cleanTitle(title)
    if (!aliases.has(key)) aliases.set(key, new Set())
    aliases.get(key).add(document)
  }
  for (const row of history) {
    if (!row.document || !row.title) continue
    addAlias('*', row.title, row.document)
    for (const target of row.targets || []) {
      if (target.state !== 'review') continue
      addAlias(target.id, row.title, row.document)
      if (target.managed?.title) addAlias(target.id, target.managed.title, row.document)
    }
  }
  const candidates = new Map()
  for (const work of works) {
    const title = cleanTitle(work.title)
    const possible = aliases.get(work.platform + ':' + title) || aliases.get('*:' + title)
    const key =
      manual[work.key]?.id ||
      (possible?.size === 1 ? 'source:' + [...possible][0] : title ? 'title:' + title : work.key)
    if (!candidates.has(key)) candidates.set(key, [])
    candidates.get(key).push(work)
  }
  const groups = []
  for (const [id, entries] of candidates) {
    if (new Set(entries.map((w) => w.platform)).size !== entries.length) {
      for (const work of entries)
        groups.push({ id: work.key, title: work.title, keys: [work.key], basis: 'single' })
    } else {
      const manualTitle = manual[entries[0].key]?.title
      const sourceTitle =
        id.startsWith('source:') && history.find((row) => row.document === id.slice(7))?.title
      groups.push({
        id,
        title: manualTitle || sourceTitle || entries[0].title,
        keys: entries.map((w) => w.key),
        basis: manualTitle ? 'manual' : sourceTitle ? 'source' : entries.length > 1 ? 'title' : 'single',
      })
    }
  }
  return groups.sort((a, b) => b.keys.length - a.keys.length || a.title.localeCompare(b.title, 'zh-CN'))
}

function engagement(file, context, history) {
  let cache = { platforms: {}, manual: {} }
  try {
    cache = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {}
  const statuses = {}
  const tabs = new Map()
  let busy = false
  let matchStatus = {}
  function save() {
    const temp = file + '.tmp'
    fs.writeFileSync(temp, JSON.stringify(cache), { mode: 0o600 })
    fs.renameSync(temp, file)
  }
  const allWorks = () => Object.values(cache.platforms).flatMap((entry) => entry.works)
  const getKey = () => matchingKey(path.dirname(file))
  const baseGroups = (works) => groupWorks(works, history, cache.manual)
  const workGroups = (works) =>
    applyMatches(baseGroups(works), works, cache.ai?.matches, cache.aiRejected, cleanTitle)
  async function matchWorks(force = false) {
    const key = getKey()
    if (!key) {
      if (force) throw Error('本机尚未配置 DeepSeek 密钥。')
      return
    }
    const works = allWorks()
    const plan = planMatches(baseGroups(works), works)
    if (!force && plan.signature === cache.ai?.signature) return
    matchStatus = { running: true }
    try {
      const matches = await identifyWorks(plan, key)
      cache.ai = { signature: plan.signature, matches, at: Date.now() }
      save()
      matchStatus = {}
    } catch (error) {
      matchStatus = {
        error: error.message.startsWith('DeepSeek') ? error.message : 'DeepSeek 识别失败，请稍后重试。',
      }
    }
  }
  function snapshot() {
    const works = allWorks()
    return {
      busy,
      platforms: platforms.map(({ id, name }) => {
        const previous = cache.platforms[id] || {}
        const current = statuses[id] || previous
        return {
          id,
          name,
          status: current.status || 'idle',
          detail: current.detail || '',
          at: previous.at || null,
          count: previous.works?.length || 0,
          open: !!tabs.get(id) && !tabs.get(id).isClosed(),
        }
      }),
      works: reviewWorks(works),
      groups: workGroups(works),
      matching: { enabled: !!getKey(), at: cache.ai?.at || null, ...matchStatus },
    }
  }
  async function run(ids) {
    try {
      const browser = await context()
      const queue = [...ids]
      await Promise.all(
        Array.from({ length: Math.min(2, queue.length) }, async () => {
          while (queue.length) {
            const id = queue.shift()
            statuses[id] = { status: 'working' }
            try {
              let page = tabs.get(id)
              if (!page || page.isClosed()) {
                page = await browser.newPage()
                page.setDefaultTimeout(7000)
                tabs.set(id, page)
              }
              const result = await deadline(collect(page, id), 100000, () => {
                void page.close().catch(() => {})
              })
              statuses[id] = { status: result.status, detail: result.detail }
              if (result.status === 'ok' || result.status === 'partial') {
                const at = Date.now()
                const works = new Map(
                  result.status === 'partial'
                    ? (cache.platforms[id]?.works || []).map((w) => [w.key, w])
                    : [],
                )
                const previous = cache.platforms[id] || {}
                const prior = new Map((previous.works || []).map((w) => [w.key, w]))
                for (const work of result.works) {
                  const savedWork = prior.get(work.key)
                  const extra = savedWork?.details
                  const merged = {
                    ...work,
                    at,
                    traffic: trafficHistory(savedWork),
                    detailId: work.detailId || savedWork?.detailId,
                    cover: work.cover || savedWork?.cover,
                    ...(extra && { details: extra }),
                  }
                  merged.traffic = trafficHistory(merged)
                  works.set(work.key, merged)
                }
                cache.platforms[id] = { ...statuses[id], at, works: [...works.values()] }
                save()
              }
            } catch (error) {
              statuses[id] = {
                status: 'error',
                detail:
                  error.message.startsWith('未识别') || error.message.startsWith('作品列表')
                    ? error.message
                    : '读取失败，请检查后台页面或网络后重试。',
              }
            }
          }
        }),
      )
      await matchWorks()
    } catch {
      for (const id of ids) statuses[id] = { status: 'error', detail: '无法启动稿桥的浏览器。' }
    } finally {
      busy = false
    }
  }
  return {
    snapshot,
    get busy() {
      return busy
    },
    async action(input) {
      if (input.op === 'focus') {
        const page = tabs.get(input.id)
        if (!page || page.isClosed()) throw Error('后台窗口已关闭，请重新同步。')
        await page.bringToFront()
        return
      }
      if (busy) throw Error('互动数据正在同步。')
      if (input.op === 'sync') {
        if (input.id && !Object.hasOwn(portals, input.id)) throw Error('平台无效。')
        const ids = input.id ? [input.id] : Object.keys(portals)
        for (const id of ids) statuses[id] = { status: 'queued' }
        busy = true
        void run(ids)
        return
      }
      if (input.op === 'match') {
        if (!getKey()) throw Error('本机尚未配置 DeepSeek 密钥。')
        busy = true
        void matchWorks(true).finally(() => {
          busy = false
        })
        return
      }
      if (input.op === 'details') {
        if (!Array.isArray(input.keys)) throw Error('请选择作品。')
        const keys = new Set(input.keys)
        const works = allWorks().filter((work) => keys.has(work.key))
        if (!works.length || works.length > platforms.length)
          throw Error('请选择一件作品进行跨平台详情同步。')
        busy = true
        try {
          const browser = await context()
          let loaded = 0
          for (const work of works) {
            const extra = await collectDetails(browser, work, cleanTitle).catch(() => ({}))
            if (Object.keys(extra).length) {
              work.details = { ...work.details, ...extra }
              work.traffic = trafficHistory(work)
              loaded++
            }
          }
          if (!loaded)
            throw Error('这些作品暂无可读取的详情指标。可先在稿桥浏览器打开对应作品的数据详情页。')
          save()
        } finally {
          busy = false
        }
        return
      }
      if (input.op === 'group') {
        if (!Array.isArray(input.keys)) throw Error('关联作品参数无效。')
        const selected = new Set(input.keys)
        const works = allWorks().filter((work) => selected.has(work.key))
        const title = String(input.title || '')
          .trim()
          .slice(0, 400)
        if (
          works.length < 2 ||
          works.length !== selected.size ||
          !title ||
          new Set(works.map((work) => work.platform)).size !== works.length
        )
          throw Error('请为同一作品选择至少两个不同平台的记录。')
        const id = 'manual:' + randomUUID()
        const replaced = new Set(works.map((work) => cache.manual[work.key]?.id).filter(Boolean))
        for (const [key, group] of Object.entries(cache.manual))
          if (replaced.has(group.id)) delete cache.manual[key]
        for (const work of works) cache.manual[work.key] = { id, title }
        save()
        return
      }
      if (input.op === 'ungroup') {
        if (String(input.id).startsWith('ai:')) {
          const group = workGroups(allWorks()).find((item) => item.id === input.id)
          if (group?.variants) {
            const keys = [...group.variants].sort()
            const pairs = keys.flatMap((key, i) => keys.slice(i + 1).map((other) => [key, other]))
            const blocked = new Map(
              [...(cache.aiRejected || []), ...pairs].map((pair) => [pair.join('|'), pair]),
            )
            cache.aiRejected = [...blocked.values()].slice(-4000)
          }
        }
        for (const [key, group] of Object.entries(cache.manual))
          if (group.id === input.id) delete cache.manual[key]
        save()
        return
      }
      throw Error('操作无效。')
    },
  }
}
function deadline(task, ms, expire = () => {}) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      expire()
      reject(Error('等待平台响应超时。'))
    }, ms)
  })
  return Promise.race([task, timeout]).finally(() => clearTimeout(timer))
}
module.exports = { engagement, collect, groupWorks, normalizeWork, coverHosts }
