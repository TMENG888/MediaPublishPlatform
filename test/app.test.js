const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright-core')
const { normalize } = require('../lib/source-url')
const { build } = require('../lib/render')
const { read } = require('../lib/import')
const { enter, fill, trusted, isArticle } = require('../lib/editor')
const targets = require('../lib/platforms')

const pixel =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const article = build({
  title: '测试标题',
  items: [
    { type: 'heading2', html: '小标题' },
    { type: 'text', html: '图前<strong>加粗</strong>' },
    { type: 'image', data: pixel, width: 1, align: 'center' },
    { type: 'text', html: '图后内容' },
  ],
})
let browser
before(async () => {
  browser = await chromium.launch({ channel: process.env.TEST_BROWSER || 'chrome' })
})
after(async () => {
  await browser?.close()
})

test('Only Feishu source URLs accepted', () => {
  assert.equal(
    normalize('https://demo.feishu.cn/docx/testAbc123?from=a'),
    'https://demo.feishu.cn/docx/testAbc123',
  )
  for (const u of [
    'http://demo.feishu.cn/wiki/abcdef',
    'https://feishu.cn.example.com/docx/abcdef',
    'https://user@feishu.cn/docx/abcdef',
    'file:///tmp',
    'https://feishu.cn/file/abcdef',
    'https://feishu.cn:8888/wiki/abcdef',
  ])
    assert.throws(() => normalize(u))
  assert.equal(targets.filter((t) => t.skip).length, 1)
  assert.equal(targets.find((t) => t.id === 'channels').url, undefined)
})
test('Styles, markdown, lists and sanitization', () => {
  const { parts } = build({
    title: '标题',
    items: [
      { type: 'heading2', html: 'Heading' },
      { type: 'bullet', html: 'one' },
      { type: 'bullet', html: 'two' },
      { type: 'code', html: 'x = 3\n  return x' },
      {
        type: 'text',
        html: '<script>alert(1)</script><a href="javascript:x" onclick="evil()">safe</a>',
      },
    ],
  })
  assert.match(parts[0].html, /<ul>.*one.*two.*<\/ul>/)
  assert.doesNotMatch(parts[0].html, /script|onclick|alert/)
  assert.match(parts[0].md, /## Heading/)
  assert.match(parts[0].md, /x = 3\n  return x/)
})
async function pageFor(url, html) {
  const p = await browser.newPage()
  await p.route('**/*', (route) =>
    route.request().resourceType() === 'image'
      ? route.fulfill({ body: Buffer.from(pixel.split(',')[1], 'base64'), contentType: 'image/png' })
      : route.fulfill({ body: '<!doctype html><meta charset=utf-8>' + html, contentType: 'text/html' }),
  )
  await p.goto(url)
  return p
}
test('Feishu DOM title, order, bold, code and image', async () => {
  const url = 'https://demo.feishu.cn/docx/abcdefgh'
  const p = await pageFor(
    url,
    '<section class="block docx-page-block" data-block-id="0"><div class="ace-line">标题</div><div class="block docx-text-block" data-block-id="1"><div class="ace-line"><span style="font-weight:bold">图前</span></div></div><div class="block docx-image-block" data-block-id="2"><img src="' +
      pixel +
      '"></div><div class="block docx-code-block" data-block-id="3"><div class="ace-line">代码块</div><div class="ace-line">a = 1</div><div class="ace-line">b = 2</div></div></section>',
  )
  await p.addInitScript(() => {
    window.draftProgress = () => {
      const image = document.querySelector('.docx-image-block')
      if (!document.querySelector('[data-block-id="late"]')) {
        image.insertAdjacentHTML(
          'beforebegin',
          '<div class="block docx-text-block" data-block-id="late"><div class="ace-line">稍后加载</div></div>',
        )
      }
    }
  })
  const a = await read(p, url, 1)
  assert.equal(a.title, '标题')
  assert.equal(a.images, 1)
  assert.equal(a.blocks, 4)
  assert.match(a.parts[0].text, /图前\n稍后加载/)
  assert.match(a.parts[0].html, /<strong>图前/)
  assert.ok(a.parts[1].image)
  assert.equal(a.parts[2].text, 'a = 1\nb = 2')
  await p.close()
})
const mockBody = {
  wechat: '<div class="ProseMirror" contenteditable="true"></div>',
  zhihu: '<div class="public-DraftEditor-content" contenteditable="true"></div>',
  bilibili: '<div class="ql-editor" contenteditable="true"></div>',
  xiaohongshu: '<div class="long-text-editor" contenteditable="true"></div>',
  douyin: '<div class="article-editor" contenteditable="true"></div>',
  juejin: '<div class="bytemd-editor"><textarea></textarea></div>',
  csdn: '<div class="markdown-editor"><textarea></textarea></div>',
}
function editor(t) {
  return (
    '<input placeholder="请输入标题">' +
    mockBody[t.id] +
    '<button onclick="window.submitted=true">发布</button>' +
    String.raw`<style>div{min-height:120px}</style><script>
    document.addEventListener('paste',e=>{
      if(!e.clipboardData.files.length)return
      e.preventDefault()
      const dest=e.target
      if(dest.tagName==='TEXTAREA')dest.value+='![](https://images.example.com/upload.png)'
      else {let img=new Image();img.src='https://images.example.com/upload.png'; dest.append(img)}
    })
  </script>`
  )
}
for (const t of targets.filter((x) => !x.skip))
  test(t.name + ' simulated login, retry, draft and no overwrite', async () => {
    const p = await pageFor(t.url, '<p>扫码登录</p>')
    assert.equal((await enter(p, t)).state, 'login')
    await p.setContent(editor(t))
    const f = await enter(p, t)
    assert.ok(f.title && f.body)
    const result = await fill(f, t, article)
    assert.equal(result.state, 'review')
    await assert.rejects(fill(f, t, article), /未覆盖/)
    assert.ok(!(await p.evaluate(() => window.submitted)))
    assert.equal(await p.locator('input').inputValue(), article.title)
    await p.close()
  })
test('Never write to a video page or unknown host', async () => {
  const t = targets.find((t) => t.id === 'douyin')
  const p = await pageFor(
    t.url,
    '<h1>上传视频</h1><div class="ProseMirror" contenteditable="true"></div>',
  )
  assert.equal(await isArticle(p, t), false)
  assert.equal(trusted(p, targets[0]), false)
  await p.close()
})
test('Stop before writing and preserve empty fields', async () => {
  const t = targets[0]
  const p = await pageFor(t.url, editor(t))
  await assert.rejects(
    fill(await enter(p, t), t, article, () => {
      throw Error('stop')
    }),
    /stop/,
  )
  assert.equal(await p.locator('input').inputValue(), '')
  await p.close()
})
