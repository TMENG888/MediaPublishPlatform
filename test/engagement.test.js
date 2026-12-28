const assert = require('node:assert/strict')
const { test } = require('node:test')
const { chromium } = require('playwright-core')
const { collect, normalizeWork, groupWorks } = require('../lib/engagement')

test('Keep true zero, distinguish missing and rounded counts, and omit portal parameters', () => {
  const row = normalizeWork('wechat', {
    title: '  文章　标题 ',
    link: 'https://mp.weixin.qq.com/s/Example?token=secret',
    metrics: [['阅读人数', '1.2万'], ['点赞人数', '0'], ['留言条数', '—'], ['推荐人数', '30']],
  })
  assert.equal(row.title, '文章 标题')
  assert.equal(row.url, 'https://mp.weixin.qq.com/s/Example')
  assert.deepEqual(row.metrics, {
    views: { n: 12000, raw: '1.2万', approximate: true, label: '阅读人数' },
    likes: { n: 0, raw: '0', approximate: false, label: '点赞人数' },
  })
  assert.equal(normalizeWork('wechat', { title: '不可识别', link: 'https://untrusted.invalid/s/a' }), null)
})

test('Compare by distribution history, unique titles or a saved manual association', () => {
  const works = [
    { key: 'a', platform: 'wechat', title: 'AI Agent，实践' },
    { key: 'b', platform: 'zhihu', title: 'AI Agent 实践' },
    { key: 'c', platform: 'douyin', title: '智能体实战 #AI' },
    { key: 'd', platform: 'bilibili', title: '另外的题目' },
  ]
  const history = [{
    document: 'original',
    title: 'AI Agent，实践',
    targets: [{ id: 'douyin', state: 'review', managed: { title: '智能体实战' } }],
  }]
  const found = groupWorks(works, history)
  assert.equal(found[0].basis, 'source')
  assert.deepEqual(found[0].keys, ['a', 'b', 'c'])
  assert.equal(groupWorks(works, [])[0].basis, 'title')
  const manual = { c: { id: 'manual:1', title: '手动关联' }, d: { id: 'manual:1', title: '手动关联' } }
  assert.deepEqual(groupWorks(works, history, manual).find((g) => g.basis === 'manual').keys, ['c', 'd'])
  assert.equal(groupWorks([...works, { ...works[0], key: 'e' }], history).some((g) => g.keys.length > 1), false)
})

test('Read multiple WeChat publication pages and verify per-work statistics', async (t) => {
  const browser = await chromium.launch({ channel: process.env.TEST_BROWSER || 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route('https://mp.weixin.qq.com/**', (route) => {
    const url = new URL(route.request().url())
    const page = url.searchParams.get('page') === '2' ? 2 : 1
    const cards = url.pathname === '/' ? '<a href="/cgi-bin/appmsgpublish">发表记录</a>' :
      '<p>共发表了 2 次</p><article class="weui-desktop-mass-appmsg__bd_container">' +
      '<a class="weui-desktop-mass-appmsg__title" href="/s/article' + page + '">图文 ' + page + '</a>' +
      '<div class="weui-desktop-tooltip__wrp"><div class="weui-desktop-mass-media__data__inner">' +
      page + '</div><span class="weui-desktop-tooltip">阅读人数</span></div></article>' +
      '<nav class="weui-desktop-pagination">' +
      (page === 1 ? '<a href="/cgi-bin/appmsgpublish?page=2">下一页</a>' : '') + '</nav>'
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: cards })
  })
  const result = await collect(page, 'wechat')
  assert.equal(result.status, 'ok')
  assert.deepEqual(result.works.map((w) => w.metrics.views.n), [1, 2])
})
