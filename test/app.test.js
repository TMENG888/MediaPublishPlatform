const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright-core')
const { normalize } = require('../lib/source-url')
const { build } = require('../lib/render')
const { read, scan } = require('../lib/import')
const { enter, fill, trusted, isArticle, paste } = require('../lib/editor')
const targets = require('../lib/platforms')
const { pickPage, repeatJob } = require('../lib/reuse')
const { verifyImages } = require('../lib/editor')
const { applyTopics } = require('../lib/topics')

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
test('Repeated start skips live finished editors and only queues unfinished targets once', () => {
  const current = { url: targets[0].url, id: 'A' }
  const job = {
    url: current.url,
    targets: [
      { id: 'wechat', state: 'review' },
      { id: 'csdn', state: 'manual' },
    ],
  }
  const pages = new Map([['wechat', { isClosed: () => false }]])
  const repeat = () => repeatJob(job, current, current.url, ['wechat', 'csdn', 'zhihu'], 'A', pages)
  assert.deepEqual(repeat(), ['csdn', 'zhihu'])
  assert.deepEqual(repeat(), ['csdn', 'zhihu'])
  assert.equal(job.targets.length, 3)
  job.targets.forEach((t) => {
    t.state = 'review'
    pages.set(t.id, { isClosed: () => false })
  })
  assert.deepEqual(repeat(), [])
  pages.delete('wechat')
  assert.deepEqual(repeat(), ['wechat'])
  assert.equal(repeatJob(job, current, current.url, ['wechat'], 'B', pages), false)
})
test('Reuse complete draft before pinned partial and empty editors, with no tab creation', async () => {
  const t = targets[1],
    ctx = await browser.newContext()
  await ctx.route('**/*', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<meta charset=utf-8><input placeholder="标题"><div contenteditable="true" style="min-height:40px" class="public-DraftEditor-content"></div>',
    }),
  )
  const small = { title: '现有文章', parts: [{ text: '第一段' }, { text: '第二段' }] }
  const tabs = []
  for (const text of ['第一段', '', '第一段第二段']) {
    const p = await ctx.newPage()
    await p.goto(t.url)
    if (text) {
      await p.locator('input').fill(small.title)
      await p.locator('div').fill(text)
    }
    tabs.push(p)
  }
  const pick = () => pickPage(t, small, tabs[0], ctx.pages(), true)
  assert.equal((await pick()).page, tabs[2])
  assert.ok((await pick()).complete)
  assert.equal(ctx.pages().length, 3)
  await tabs[2].close()
  assert.equal((await pick()).page, tabs[0])
  assert.ok((await pick()).resume)
  await tabs[0].close()
  assert.equal((await pick()).page, tabs[1])
  await ctx.close()
})
test('Xiaohongshu opens long article and uses the body image picker', async () => {
  const t = targets.find((t) => t.id === 'xiaohongshu')
  const p = await pageFor(
    t.url,
    '<span>上传视频</span><div class="creator-tab active">写长文</div><div>新建文章<button onclick="document.querySelector(\'main\').hidden=false">开始写作</button></div><main hidden><textarea aria-label="长文标题"></textarea><div class="article-editor" aria-label="长文正文" contenteditable="true" style="min-height:120px"><br></div><div class="article-toolbar"><button aria-label="插入图片" onclick="document.querySelector(\'input\').click()">插入图片</button></div><input hidden type="file" onchange="let img=new Image();img.src=\'https://mock.test/img.png\';document.querySelector(\'.article-editor\').append(img)"></main>',
  )
  const fields = await enter(p, t)
  assert.ok(fields.body)
  assert.equal((await fill(fields, t, { ...article, parts: [article.parts[1]] })).state, 'review')
  assert.equal(await p.locator('input').evaluate((x) => x.files[0].name), 'article-1.png')
  await p.close()
})
test('Zhihu ignores the empty caption hint and checks image shape', async () => {
  const t = targets[1]
  const p = await pageFor(
    t.url,
    '<div id="body">图前<img src="' +
      pixel +
      '"><figcaption class="Image-caption is-placeholder">添加图片注释</figcaption>图后</div>',
  )
  const got = await state(p.locator('#body'), false)
  assert.equal(got.ordered, '图前\uFFFC图后')
  verifyImages(got, article, t)
  assert.throws(() => verifyImages({ ...got, sizes: [[800, 600]] }, article, t), /比例/)
  await p.close()
})
test('CSDN dismisses template picker without inserting a template', async () => {
  const t = targets[4]
  const p = await pageFor(
    t.url,
    editor(t) +
      '<div role="dialog">模版库<button title="关闭" class="modal__close-button" onclick="this.parentElement.hidden=true">关闭</button><button onclick="window.inserted=true">添加到正文</button></div>',
  )
  const fields = await enter(p, t)
  assert.ok(fields.body)
  assert.equal(await p.locator('[role=dialog]').isVisible(), false)
  assert.ok(!(await p.evaluate(() => window.inserted)))
  await p.close()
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
test('Feishu rechecks virtualized paragraphs between two already mounted pictures', async () => {
  const p = await browser.newPage()
  const img = (id) =>
    '<div class="block docx-image-block" data-block-id="' + id + '"><img src="' + pixel + '"></div>'
  await p.setContent(
    '<div class="docx-page-block"><div class="ace-line">标题</div>' + img('z') + img('a') + '</div>',
  )
  await p.evaluate(() => {
    let pass = 0
    window.draftProgress = () => {
      if (++pass === 2)
        document
          .querySelector('[data-block-id=a]')
          .insertAdjacentHTML(
            'beforebegin',
            '<div class="block docx-text-block" data-block-id="late"><div class="ace-line">图间说明</div></div>',
          )
    }
  })
  const data = await p.evaluate(scan, 'test')
  assert.deepEqual(data.warnings, [])
  assert.deepEqual(
    data.items.map((x) => x.type),
    ['image', 'text', 'image'],
  )
  assert.equal(data.items[1].html, '图间说明')
  await p.close()
})
test('Feishu flags a paragraph that disappears across reads even with both images still present', async () => {
  const p = await browser.newPage()
  await p.setContent(
    '<div class="docx-page-block"><div class="ace-line">标题</div><div class="block docx-image-block" data-block-id="prev"><img src="' +
      pixel +
      '"></div><div class="block docx-text-block" data-block-id="middle"><div class="ace-line">图间说明</div></div><div class="block docx-image-block" data-block-id="next"><img src="' +
      pixel +
      '"></div></div>',
  )
  await p.evaluate(() => {
    window.draftProgress = () => document.querySelector('[data-block-id=middle]')?.remove()
  })
  const data = await p.evaluate(scan, 'test')
  assert.match(data.warnings.join(''), /不一致/)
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
    const platform = { ...t, managed: {} }
    await applyTopics(f, platform, article, ['AI', 'AI Agent'], () => {})
    const expected = { wechat: '#AI #AIAgent', bilibili: '#AI #AIAgent' }
    assert.equal(platform.managed.footer || '', expected[t.id] || '')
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

const { getFields, state, plan } = require('../lib/editor')
test('WeChat title and article are different ProseMirror nodes, ignoring separator images', async () => {
  const t = targets[0]
  const p = await pageFor(
    t.url,
    '<div class="title-editor__input"><div class="ProseMirror" contenteditable="true" data-placeholder="请在这里输入标题">题</div></div><div class="rich_media_content"><div contenteditable="true" class="ProseMirror"><div class="editor_content_placeholder">从这里开始</div>正文<img class="ProseMirror-separator"></div></div>',
  )
  const fields = await getFields(p, t)
  assert.equal(await fields.title.innerText(), '题')
  const s = await state(fields.body, false)
  assert.equal(s.ordered, '正文')
  assert.deepEqual(s.srcs, [])
  await p.close()
})
test('WeChat follows an article popup even without an opener', async () => {
  const t = targets[0]
  const p = await pageFor(
    t.url,
    '<div class="new-creation__menu-content"><a href="/cgi-bin/appmsg" rel="noopener" target="_blank">文章</a></div>',
  )
  await p
    .context()
    .route('**/cgi-bin/appmsg', (r) =>
      r.fulfill({ contentType: 'text/html', body: '<meta charset=utf-8>' + editor(t) }),
    )
  let opened
  const f = await enter(p, t, (page) => (opened = page))
  assert.ok(opened && opened === f.p && p !== opened)
  await p.context().close()
})
test('Bilibili same-site editor frame, line numbers, captions and inline images', async () => {
  const t = targets[2]
  const p = await pageFor(t.url, '<iframe></iframe>')
  await p.route('**/york/read-editor', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body:
        '<meta charset=utf-8><textarea class="title-input__inner" maxlength="50"></textarea><div class="tiptap ProseMirror" contenteditable="true">示例<span class="eva3-code-block-line-number">1</span><img src="' +
        pixel +
        '"><div class="eva3-image-caption is-placeholder">注释</div></div>',
    }),
  )
  await p.evaluate(() => (document.querySelector('iframe').src = '/york/read-editor'))
  await p.frameLocator('iframe').locator('textarea').waitFor()
  const f = await getFields(p, t)
  assert.ok(f?.frame !== p.mainFrame())
  const got = await state(f.body, false)
  assert.equal(got.ordered, '示例\uFFFC')
  assert.equal(got.srcs[0], pixel)
  await p.close()
})
test('Bilibili appends after a terminal image and stops on a mismatched selection', async () => {
  const p = await browser.newPage()
  await p.setContent(`<div class="ProseMirror eva3-editor" contenteditable="true"><p>图前</p><div class="eva3-enhanced-image-wrapper" contenteditable="false"><img class="eva3-image-content" style="width:80px;height:40px" src="${pixel}"></div></div>
    <script>
    const el = document.querySelector('.ProseMirror')
    el.onclick = () => {
      el.focus()
      const range = document.createRange()
      range.selectNode(window.wrong ? el.firstChild : el.lastChild)
      getSelection().removeAllRanges()
      getSelection().addRange(range)
    }
    el.onkeydown = e => {
      if(e.key !== 'Enter') return
      e.preventDefault()
      const line = document.createElement('p')
      line.append(document.createElement('br'))
      el.append(line)
      getSelection().collapse(line,0)
    }
    el.onpaste = e => {
      e.preventDefault()
      getSelection().anchorNode.textContent=e.clipboardData.getData('text/plain')
    }
    </script>`)
  const body = p.locator('.ProseMirror')
  const append = () => paste(body, { html: '<p>图后</p>', text: '图后' }, false, targets[2], 1)
  await p.evaluate(() => (window.wrong = true))
  await assert.rejects(append(), /末图未选中/)
  assert.equal((await state(body, false)).ordered, '图前\uFFFC')
  await p.evaluate(() => (window.wrong = false))
  await append()
  assert.equal((await state(body, false)).ordered, '图前\uFFFC图后')
  await p.close()
})
test('CSDN activates placeholder title and resumes only matching content', async () => {
  const t = targets[4]
  const p = await pageFor(
    t.url,
    '<div class="article-bar__title-display" onclick="this.nextSibling.hidden=false;this.hidden=true">【无标题】</div><input class="article-bar__title" hidden value="【无标题】"><pre contenteditable="true" class="editor__inner"><br></pre>',
  )
  const f = await getFields(p, t)
  const short = { title: '测试标题', images: 0, parts: [{ md: '第一小节' }] }
  assert.equal((await fill(f, t, short)).state, 'review')
  const more = { ...short, parts: [...short.parts, { md: '第二小节' }] }
  assert.equal((await fill(f, t, more, undefined, undefined, true)).state, 'review')
  assert.equal((await f.body.innerText()).replace(/\s/g, ''), '第一小节第二小节')
  await f.body.fill('手动改写')
  await assert.rejects(fill(f, t, more, undefined, undefined, true), /未继续追加/)
  await p.close()
})
test('Douyin selects article tab, opens editor and preserves full title and image warnings', async () => {
  const t = targets[6]
  const p = await pageFor(
    t.url,
    '<div class="tab-item" onclick="this.classList.add(\'active\');document.getElementById(\'new\').hidden=false">发布文章</div><button id="new" hidden onclick="history.pushState(null,\'\',\'/creator-micro/content/post/article\');document.querySelector(\'main\').hidden=false">我要发文</button><main hidden><input placeholder="文章标题"><div class="tiptap ProseMirror" contenteditable="true"><div class="node-image"><img src="' +
      pixel +
      '"><button>编辑图片</button><div class="watermarkTip-1">含有水印</div></div></div><button onclick="window.posted=true">发布</button></main>',
  )
  const f = await enter(p, t)
  assert.ok(f.body)
  const got = await state(f.body, false)
  assert.equal(got.ordered, '\uFFFC')
  assert.match(got.warnings[0], /第 1 张图.*水印/)
  const long = { ...article, title: '测试超长标题：' + '甲'.repeat(35) }
  const adjusted = plan(t, long, -1)
  assert.equal(adjusted.title, long.title.slice(0, 30))
  assert.equal(adjusted.parts[0].text, long.title)
  assert.ok(!(await p.evaluate(() => window.posted)))
  await p.close()
})
