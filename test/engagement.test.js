const assert = require('node:assert/strict')
const { test } = require('node:test')
const { EventEmitter } = require('node:events')
const { chromium } = require('playwright-core')
const { collect, normalizeWork, groupWorks } = require('../lib/engagement')
const { advancedMetric, reviewWorks, dayKey, recordTraffic } = require('../lib/insight-metrics')
const { observeDouyin } = require('../lib/insight-source')
const { planMatches, identifyWorks, applyMatches } = require('../lib/work-matching')

test('DeepSeek receives titles and platform only and cannot force invalid IDs or overwrite manual work', async () => {
  const works = [
    {
      key: 'a',
      platform: 'wechat',
      title: '用 Agent 做技术选型',
      metrics: { views: { n: 800 } },
      cover: 'https://mmbiz.qpic.cn/image',
    },
    { key: 'b', platform: 'douyin', title: 'Agent 技术选型实战', metrics: { views: { n: 30 } } },
    { key: 'c', platform: 'zhihu', title: '人工匹配过的文章', metrics: {} },
  ]
  const groups = [
    { id: 'a', title: works[0].title, keys: ['a'], basis: 'source' },
    { id: 'b', title: works[1].title, keys: ['b'], basis: 'single' },
    { id: 'm', title: works[2].title, keys: ['c'], basis: 'manual' },
  ]
  const plan = planMatches(groups, works)
  const matches = await identifyWorks(plan, 'test-key', async (url, options) => {
    assert.equal(url, 'https://api.deepseek.com/chat/completions')
    const prompt = JSON.parse(JSON.parse(options.body).messages[1].content)
    assert.equal(prompt.length, 1)
    assert.deepEqual(Object.keys(prompt[0].left[0]), ['platform', 'title'])
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{"same":[4,1,1]}' } }] }) }
  })
  assert.deepEqual(matches, [['a', 'b']])
  const normalize = (title) => title.replace(/\s/g, '')
  const merged = applyMatches(groups, works, matches, [], normalize)
  assert.deepEqual(merged[0].keys.sort(), ['a', 'b'])
  assert.equal(merged[0].basis, 'ai')
  assert.ok(merged.some((group) => group.id === 'm'))
  assert.equal(applyMatches(groups, works, matches, [['a', 'b']], normalize).length, 3)
  assert.equal(applyMatches(groups, works, [['b', 'c']], [], normalize).length, 3)
})

test('AI grouping retains duplicate versions without counting a platform twice', () => {
  const works = [
    { key: 'a', platform: 'wechat', title: '同一标题', at: 1, metrics: { views: { n: 200 } } },
    { key: 'b', platform: 'wechat', title: '同一 标题', at: 2, metrics: { views: { n: 20 } } },
    { key: 'c', platform: 'douyin', title: '改过的标题', at: 1, metrics: {} },
  ]
  const groups = works.map((w) => ({ id: w.key, title: w.title, keys: [w.key], basis: 'single' }))
  const result = applyMatches(groups, works, [['a', 'b', 'c']], [], (title) => title.replace(/\s/g, ''))
  assert.deepEqual(result[0].keys, ['b', 'c'])
  assert.deepEqual(result[0].variants, ['a', 'b', 'c'])
  assert.equal(applyMatches(groups, works, [['a', 'b']], [], (title) => title).length, 3)
})

test('Keep an infographic and the full technical guide separate', () => {
  const works = [
    { key: 'a', platform: 'wechat', title: 'AI 决策模型，一张图讲透三种核心机制', metrics: {} },
    { key: 'b', platform: 'bilibili', title: 'AI 决策模型完整技术指南：三种核心机制', metrics: {} },
  ]
  const groups = works.map((work) => ({
    id: work.key,
    title: work.title,
    keys: [work.key],
    basis: 'single',
  }))
  assert.equal(planMatches(groups, works).pairs.length, 0)
  assert.equal(applyMatches(groups, works, [['a', 'b']], [], (title) => title).length, 2)
})

test('Preserve distinct entry metrics and normalize explicit percentage and duration units', () => {
  assert.deepEqual(advancedMetric('推荐页点击率', '2.50％'), [
    'recommendationCtr',
    { n: 0.025, raw: '2.50%', label: '推荐页点击率', unit: 'rate' },
  ])
  assert.equal(advancedMetric('详情页进入率', '2.5%')[0], 'detailCtr')
  assert.equal(advancedMetric('文案展开率', '4.05%')[0], 'expansionRate')
  assert.equal(advancedMetric('封面点击率', '0%')[1].n, 0)
  assert.equal(advancedMetric('平均阅读时长', '0.25 分钟')[1].n, 15)
  assert.equal(advancedMetric('平均观看时长', '01:10')[1].n, 70)
  assert.equal(advancedMetric('完播率', '2.5'), null)
  assert.equal(advancedMetric('划走率', '101%'), null)
})

test('Prefer real reads and use one matching conversion rate for play-based works', () => {
  const at = Date.parse('2026-12-28T08:00:00+08:00')
  const list = [
    {
      kind: 'article',
      metrics: { views: { n: 321, label: '阅读人数' }, detailCtr: { n: 0.2, unit: 'rate' } },
    },
    {
      kind: 'article',
      metrics: {
        views: { n: 4420, label: '播放量' },
        detailCtr: { n: 0.0325, unit: 'rate', label: '详情页进入率' },
        expansionRate: { n: 0.05, unit: 'rate', label: '文案展开率' },
      },
    },
    {
      kind: 'note',
      metrics: {
        views: { n: 692, label: '播放' },
        detailCtr: { n: 0.06, unit: 'rate', label: '详情页进入率' },
        expansionRate: { n: 0.0405, unit: 'rate', label: '文案展开率' },
      },
    },
    {
      kind: 'video',
      metrics: { views: { n: 200, label: '播放' }, completion: { n: 0.5, unit: 'rate' } },
    },
    {
      kind: 'note',
      metrics: {
        views: { n: 200, label: '播放' },
        expansionRate: { n: 0, unit: 'rate', label: '文案展开率' },
      },
    },
  ]
  const [native, article, note, missing, zero] = reviewWorks(
    list.map((work) => ({ ...work, platform: 'douyin', at })),
  )
  assert.equal(native.metrics.reads.n, 321)
  assert.equal(native.metrics.reads.estimated, undefined)
  assert.equal(article.metrics.reads.n, 144)
  assert.equal(article.metrics.reads.source, '按详情页进入率估算')
  assert.equal(note.metrics.reads.n, 28)
  assert.equal(note.metrics.reads.source, '按文案展开率估算')
  assert.equal(note.metrics.reads.approximate, true)
  assert.equal(missing.metrics.reads, undefined)
  assert.equal(zero.metrics.reads.n, 0)
  assert.equal(
    normalizeWork('douyin', {
      title: '图文',
      date: '2026-12-28',
      metrics: [
        ['播放', '300'],
        ['阅读量', '51'],
      ],
    }).metrics.views.n,
    51,
  )
})

test('Migrate real read snapshots without reusing older play counts or rates for the trend', () => {
  const at = Date.parse('2026-12-28T08:00:00+08:00')
  const yesterday = at - 86400000
  const olderReading = { n: 11, label: '阅读量', day: dayKey(yesterday), at: yesterday }
  const olderPlayback = { n: 300, label: '播放', day: dayKey(yesterday), at: yesterday }
  const [native, estimate, stale] = reviewWorks([
    { platform: 'zhihu', at, metrics: { views: { n: 45, label: '阅读量' } }, traffic: [olderReading] },
    {
      platform: 'douyin',
      at,
      metrics: {
        views: { n: 120, label: '播放' },
        detailCtr: { n: 0.3, unit: 'rate', label: '详情页进入率' },
      },
      traffic: [olderPlayback],
    },
    {
      platform: 'douyin',
      at,
      metrics: { views: { n: 100, label: '播放' } },
      details: { expansionRate: { n: 0.4, unit: 'rate', label: '文案展开率', at: yesterday } },
    },
  ])
  assert.deepEqual(
    native.traffic.map((row) => row.n),
    [11, 45],
  )
  assert.deepEqual(
    estimate.traffic.map((row) => row.n),
    [36],
  )
  assert.equal(estimate.traffic[0].estimated, true)
  assert.equal(stale.metrics.reads.n, 40)
  assert.deepEqual(stale.traffic, [])
})

test('Score against comparable peers and leave incomplete combinations and invalid rates missing', () => {
  const works = Array.from({ length: 6 }, (_, i) => {
    const rate = (label, n) => ({ label, n, unit: 'rate' })
    return {
      platform: 'douyin',
      kind: 'article',
      metrics: {
        views: { n: 100, label: '播放' },
        saves: { n: i + 1, label: '收藏' },
        likes: { n: i, label: '点赞' },
        recommendationCtr: rate('推荐页点击率', i / 10),
        swipe: rate('划走率', 1 - i / 10),
        completion: rate('完读率', i / 10),
        negativeRate: rate('不感兴趣率', 1 - i / 10),
        duration: { n: 15 + i, label: '平均阅读时长', unit: 'seconds' },
      },
    }
  })
  const rows = reviewWorks([
    ...works,
    { ...works[0], kind: 'video' },
    {
      platform: 'wechat',
      kind: 'article',
      metrics: {
        views: { n: 0, label: '阅读人数' },
        likes: { n: 5, label: '点赞' },
      },
    },
  ])
  const high = rows[5].metrics,
    low = rows[0].metrics
  for (const key of ['packagingScore', 'impactScore', 'interestScore', 'valueScore']) {
    assert.equal(high[key].n, 100)
    assert.equal(low[key].n, 0)
    assert.equal(rows[6].metrics[key], undefined)
  }
  assert.equal(low.likeRate.n, 0)
  assert.equal(rows[7].metrics.likeRate, undefined)
  assert.equal(reviewWorks(works.slice(0, 5))[0].metrics.interestScore, undefined)
})

test('Keep the latest sample per Beijing day and do not generate intervening dates', () => {
  const first = Date.parse('2026-12-27T15:59:00Z')
  const second = Date.parse('2026-12-27T16:00:00Z')
  assert.equal(dayKey(first), '2026-12-27')
  assert.equal(dayKey(second), '2026-12-28')
  let rows = recordTraffic([], { n: 0 }, first)
  rows = recordTraffic(rows, { n: 1 }, second)
  rows = recordTraffic(rows, { n: 2 }, second + 1000)
  rows = recordTraffic(rows, { n: 3 }, second + 3 * 86400000)
  assert.deepEqual(
    rows.map((row) => [row.day, row.n]),
    [
      ['2026-12-27', 0],
      ['2026-12-28', 2],
      ['2026-12-31', 3],
    ],
  )
})

test('Use authenticated list fields for retention and never turn private placeholders into zeros', async () => {
  const page = new EventEmitter()
  const works = [
    { title: '公开作品', metrics: { views: { n: 180, label: '播放' } } },
    { title: '私密作品', metrics: {} },
  ]
  await observeDouyin(
    page,
    async () => {
      page.emit('response', {
        url: () => 'https://creator.douyin.com/janus/douyin/creator/pc/work_list',
        ok: () => true,
        json: async () => ({
          items: [
            {
              id: '1000000000001',
              type: 8,
              description: '公开作品',
              metrics: {
                view_count: '180',
                long_article_finish_ratio: '0.125',
                dislike_rate: '0',
                cover_click_rate: '0.1',
                enter_detail_ratio: '0.6',
              },
            },
            {
              id: '1000000000002',
              type: 8,
              description: '私密作品',
              metrics: { view_count: '0', long_article_finish_ratio: '0' },
            },
          ],
        }),
      })
      return { works }
    },
    (title) => title,
  )
  assert.equal(works[0].metrics.completion.n, 0.125)
  assert.equal(works[0].metrics.negativeRate.n, 0)
  assert.equal(works[0].metrics.coverCtr.n, 0.1)
  assert.equal(works[0].metrics.detailCtr.n, 0.6)
  assert.equal(works[0].metrics.recommendationCtr, undefined)
  assert.deepEqual(works[1].metrics, {})
})

test('Keep true zero, distinguish missing and rounded counts, and omit portal parameters', () => {
  const row = normalizeWork('wechat', {
    title: '  文章　标题 ',
    link: 'https://mp.weixin.qq.com/s/Example?token=secret',
    metrics: [
      ['阅读人数', '1.2万'],
      ['点赞人数', '0'],
      ['留言条数', '—'],
      ['推荐人数', '30'],
    ],
  })
  assert.equal(row.title, '文章 标题')
  assert.equal(row.url, 'https://mp.weixin.qq.com/s/Example')
  assert.deepEqual(row.metrics, {
    views: { n: 12000, raw: '1.2万', approximate: true, label: '阅读人数' },
    likes: { n: 0, raw: '0', approximate: false, label: '点赞人数' },
  })
  assert.equal(
    normalizeWork('wechat', { title: '不可识别', link: 'https://untrusted.invalid/s/a' }),
    null,
  )
})

test('Compare by distribution history, unique titles or a saved manual association', () => {
  const works = [
    { key: 'a', platform: 'wechat', title: 'AI Agent，实践' },
    { key: 'b', platform: 'zhihu', title: 'AI Agent 实践' },
    { key: 'c', platform: 'douyin', title: '智能体实战 #AI' },
    { key: 'd', platform: 'bilibili', title: '另外的题目' },
  ]
  const history = [
    {
      document: 'original',
      title: 'AI Agent，实践',
      targets: [{ id: 'douyin', state: 'review', managed: { title: '智能体实战' } }],
    },
  ]
  const found = groupWorks(works, history)
  assert.equal(found[0].basis, 'source')
  assert.deepEqual(found[0].keys, ['a', 'b', 'c'])
  assert.equal(groupWorks(works, [])[0].basis, 'title')
  const manual = { c: { id: 'manual:1', title: '手动关联' }, d: { id: 'manual:1', title: '手动关联' } }
  assert.deepEqual(groupWorks(works, history, manual).find((g) => g.basis === 'manual').keys, ['c', 'd'])
  assert.equal(
    groupWorks([...works, { ...works[0], key: 'e' }], history).some((g) => g.keys.length > 1),
    false,
  )
})

test('Read multiple WeChat publication pages and verify per-work statistics', async (t) => {
  const browser = await chromium.launch({ channel: process.env.TEST_BROWSER || 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route('https://mp.weixin.qq.com/**', (route) => {
    const url = new URL(route.request().url())
    const page = url.searchParams.get('page') === '2' ? 2 : 1
    const cards =
      url.pathname === '/'
        ? '<a href="/cgi-bin/appmsgpublish">发表记录</a>'
        : '<p>共发表了 2 次</p><article class="weui-desktop-mass-appmsg__bd_container">' +
          '<a class="weui-desktop-mass-appmsg__title" href="/s/article' +
          page +
          '">图文 ' +
          page +
          '</a>' +
          '<div class="weui-desktop-tooltip__wrp"><div class="weui-desktop-mass-media__data__inner">' +
          page +
          '</div><span class="weui-desktop-tooltip">阅读人数</span></div></article>' +
          '<nav class="weui-desktop-pagination">' +
          (page === 1 ? '<a href="/cgi-bin/appmsgpublish?page=2">下一页</a>' : '') +
          '</nav>'
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: cards })
  })
  const result = await collect(page, 'wechat')
  assert.equal(result.status, 'ok')
  assert.deepEqual(
    result.works.map((w) => w.metrics.views.n),
    [1, 2],
  )
})
