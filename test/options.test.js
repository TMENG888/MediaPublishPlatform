const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright-core')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { chooseTitle, topics, platformTags, examples, presets } = require('../public/rules')
const { normalizeOptions, optionKey } = require('../lib/options')
const { applyTopics } = require('../lib/topics')
const { applyCovers } = require('../lib/covers')
const { fill } = require('../lib/editor')

let browser
before(async () => {
  browser = await chromium.launch({ channel: process.env.TEST_BROWSER || 'chrome' })
})
after(async () => {
  await browser?.close()
})

test('Use the original first, then the optional subtitle, and clip at grapheme boundaries', () => {
  const title = '文'.repeat(50)
  for (const id of ['wechat', 'zhihu', 'bilibili', 'juejin', 'csdn', 'xiaohongshu'])
    assert.equal(chooseTitle(id, title, '短标题').title, title)
  assert.equal(chooseTitle('douyin', title, '短标题').title, '短标题')
  assert.equal(chooseTitle('douyin', title).title, title.slice(0, 30))
  assert.equal(chooseTitle('douyin', '题'.repeat(29) + '👩‍💻').title.length, 29)
  assert.equal(chooseTitle('zhihu', title, '短标题', 2).title, '短标')
  assert.equal(chooseTitle('bilibili', title + '字', '短标题').title, '短标题')
})
test('Preserve multiword topics, deduplicate and validate settings', () => {
  const parsed = topics(examples + ' #ai ＃AI Agent')
  assert.equal(parsed.length, 8)
  assert.equal(parsed[2], 'AI Agent')
  assert.deepEqual(normalizeOptions({ tags: parsed }).tags, parsed)
  assert.throws(() => normalizeOptions({ covers: { douyinFeed: { image: 'fake' } } }), /封面/)
  assert.throws(() => normalizeOptions({ tags: ['字'.repeat(71)] }), /话题/)
  assert.equal(presets.wechat[0] / presets.wechat[1], 2.35)
  const prefs = normalizeOptions()
  const updated = { ...prefs, covers: { douyinFeed: { image: 'B' } } }
  assert.equal(optionKey(prefs, 'wechat'), optionKey(updated, 'wechat'))
  assert.notEqual(optionKey(prefs, 'douyin'), optionKey(updated, 'douyin'))
  assert.notEqual(
    optionKey(updated, 'douyin'),
    optionKey({ ...prefs, covers: { douyin: { image: 'B' } } }, 'douyin'),
  )
})
test('Only WeChat and Bilibili compact and deduplicate tags, Juejin, CSDN and Xiaohongshu ignore them', () => {
  const tags = ['AI　Agent', 'aiagent', 'AI 技术']
  for (const id of ['wechat', 'bilibili']) {
    const compact = ['AIAgent', 'AI技术']
    assert.deepEqual(platformTags(id, tags), compact)
    assert.equal(
      optionKey(normalizeOptions({ tags }), id),
      optionKey(normalizeOptions({ tags: compact }), id),
    )
  }
  for (const id of ['zhihu', 'douyin']) assert.deepEqual(platformTags(id, tags), tags)
  for (const id of ['juejin', 'csdn', 'xiaohongshu']) {
    assert.deepEqual(platformTags(id, tags), [])
    assert.equal(optionKey(normalizeOptions({ tags }), id), optionKey(normalizeOptions(), id))
  }
})
test('Editor updates only its own topic suffix and preserves user edits', async () => {
  const p = await browser.newPage()
  await p.setContent('<input value="题目"><div contenteditable="true"><p>正文</p></div>')
  const fields = { title: p.locator('input'), body: p.locator('div'), frame: p.mainFrame(), p }
  const t = { id: 'wechat', managed: {} }
  const article = { title: '题目', parts: [{ text: '正文' }] }
  const run = (tags) => applyTopics(fields, t, article, tags, () => {})
  t.managed.footer = '#AI Agent #智能体'
  await fields.body.fill('正文\n#AI Agent #智能体')
  await run(['AI Agent', '智能体'])
  assert.equal(t.managed.footer, '#AIAgent #智能体')
  assert.match(await fields.body.innerText(), /#AIAgent #智能体/)
  await run(['AI Agent', '智能体'])
  assert.equal((await fields.body.innerText()).split('#').length, 3)
  await run(['开发'])
  assert.equal(t.managed.footer, '#开发')
  await run([])
  assert.equal((await fields.body.innerText()).trim(), '正文')
  await fields.body.fill('作者修改')
  await assert.rejects(() => run(['AI']), /正文有改动/)
  await assert.rejects(() => fill(fields, t, article, undefined, undefined, true), /不一致/)
  assert.equal(await fields.body.innerText(), '作者修改')
  await p.close()
})

test('Zhihu skips unavailable matches and continues selecting exact native topics', async () => {
  const p = await browser.newPage()
  await p.setContent(
    '<textarea>题目</textarea><main contenteditable="true"><p>正文</p></main><section><div><div><div><input aria-label="搜索话题"></div></div></div><aside></aside></section><div class="Popover-content"><button onclick="window.wrong=true">AI技术</button><button disabled>智能体</button><button onclick="document.querySelector(\'aside\').textContent=this.innerText">AI</button></div>',
  )
  const t = { id: 'zhihu', managed: {} }
  const fields = { title: p.locator('textarea'), body: p.locator('main'), frame: p.mainFrame(), p }
  const note = await applyTopics(
    fields,
    t,
    { title: '题目', parts: [{ text: '正文' }] },
    ['智能体', 'AI'],
    () => {},
  )
  assert.equal(note, '原生话题匹配 1 个，跳过 1 个。')
  assert.equal(await fields.body.innerText(), '正文')
  assert.equal(await p.innerText('aside'), 'AI')
  assert.ok(!(await p.evaluate(() => window.wrong)))
  await p.close()
})

test('Zhihu keeps searching after an empty dropdown until the picker fills up', async () => {
  const p = await browser.newPage()
  await p.setContent(`<section><div><div><div><input aria-label="搜索话题"></div></div></div><aside><span>已有</span></aside><div role="listbox"></div></section>
  <script>
    const input = document.querySelector('input'), list = document.querySelector('[role=listbox]')
    window.searches = []
    input.onkeydown = e => {if (e.key === 'Escape') input.hidden = true}
    input.oninput = () => {
      list.replaceChildren()
      if (!input.value) return
      searches.push(input.value)
      if (input.value === '不存在') return
      const choice = document.createElement('span')
      choice.setAttribute('role','option')
      choice.textContent = input.value
      choice.onclick = () => {
        document.querySelector('aside').append(choice)
        if (document.querySelectorAll('aside span').length === 3) input.hidden = true
      }
      list.append(choice)
    }
  </script>`)
  const note = await applyTopics(
    { frame: p.mainFrame() },
    { id: 'zhihu', managed: {} },
    {},
    ['已有', '不存在', 'AI Agent', 'C++', '超额'],
    () => {},
  )
  assert.deepEqual(await p.evaluate(() => window.searches), ['不存在', 'AI Agent', 'C++'])
  assert.equal(note, '原生话题匹配 3 个，跳过 2 个。')
  await p.close()
})

test('Bilibili keeps a linked compact column tag even if the standalone topic matches', async () => {
  const p = await browser.newPage()
  await p.setContent(
    '<input value="标题"><main contenteditable="true"><p>正文</p><p><a data-type="topic" data-label="AIAgent" contenteditable="false"> #AIAgent# </a></p></main><span class="new-tip__text">#文案#</span><div class="form-item"><span class="topic-tag-text">AIAgent</span></div>',
  )
  const t = { id: 'bilibili', managed: { footer: '#AI Agent#' } }
  const fields = { p, title: p.locator('input'), body: p.locator('main'), frame: p.mainFrame() }
  const note = await applyTopics(
    fields,
    t,
    { title: '标题', parts: [{ text: '正文' }] },
    ['AI Agent', 'AIAgent'],
    () => {},
  )
  assert.equal(t.managed.footer, '#AIAgent#')
  assert.match(note, /专栏标签 1 个/)
  assert.equal(await p.locator('a[data-type=topic]').count(), 1)
  await p.close()
})

test('WeChat sends a paste on replacement so its editor can create topic links', async () => {
  const p = await browser.newPage()
  await p.setContent(`<input value="标题"><main contenteditable="true"><p>正文</p><p>#AI Agent</p></main>
    <script>document.addEventListener('paste', e=>{
      e.preventDefault()
      const a = document.createElement('a')
      a.className = 'wx_topic_link'
      a.textContent = e.clipboardData.getData('text/plain')
      document.execCommand('insertHTML',false,a.outerHTML)
    })</script>`)
  const t = { id: 'wechat', managed: { footer: '#AI Agent' } }
  const fields = { p, title: p.locator('input'), body: p.locator('main'), frame: p.mainFrame() }
  const note = await applyTopics(
    fields,
    t,
    { title: '标题', parts: [{ text: '正文' }] },
    ['AI Agent'],
    () => {},
  )
  assert.equal(note, '公众号话题链接 1 个。')
  assert.equal(await p.locator('a.wx_topic_link').innerText(), '#AIAgent')
  await p.close()
})

test('A manually edited suffix is preserved even when only its spacing changed', async () => {
  const p = await browser.newPage()
  await p.setContent(
    '<input value="标题"><main contenteditable="true"><p>正文</p><p>#AIAgent</p></main>',
  )
  const fields = { p, title: p.locator('input'), body: p.locator('main'), frame: p.mainFrame() }
  const t = { id: 'douyin', managed: { footer: '#AI Agent' } }
  await assert.rejects(
    applyTopics(fields, t, { title: '标题', parts: [{ text: '正文' }] }, ['AI'], () => {}),
    /正文有改动/,
  )
  assert.equal(await p.locator('main p').last().innerText(), '#AIAgent')
  await p.close()
})

for (const id of ['zhihu', 'douyin', 'juejin', 'csdn', 'xiaohongshu'])
  test(id + ' removes only the previous managed suffix once', async () => {
    const p = await browser.newPage()
    const markdown = id === 'juejin' || id === 'csdn'
    await p.setContent(
      '<input value="标题">' +
        (markdown
          ? '<textarea>正文 #原文\n\n#AI Agent</textarea>'
          : '<main contenteditable="true"><p>正文 #原文</p><p>#AI Agent</p></main>'),
    )
    const t = { id, markdown, managed: { footer: '#AI Agent' } }
    const fields = {
      p,
      title: p.locator('input'),
      body: p.locator('textarea,main'),
      frame: p.mainFrame(),
    }
    const run = () =>
      applyTopics(
        fields,
        t,
        { title: '标题', parts: [{ text: '正文 #原文', md: '正文 #原文' }] },
        ['新标签'],
        () => {},
      )
    await run()
    await run()
    assert.equal(t.managed.footer, '')
    assert.equal((await fields.body.evaluate((el) => el.value ?? el.innerText)).trim(), '正文 #原文')
    await p.close()
  })
test('Xiaohongshu ignores legacy custom covers even on retry and keeps the title option', async () => {
  const id = 'xiaohongshu'
  const old = { subtitle: '短标题', tags: ['AI'], covers: { xiaohongshu: { image: 'old' } } }
  const clean = normalizeOptions(old)
  assert.deepEqual(clean.covers, {})
  assert.equal(optionKey(old, id), optionKey(normalizeOptions({ subtitle: old.subtitle }), id))
  assert.notEqual(optionKey(old, id), optionKey(normalizeOptions(), id))
  const t = { id, managed: { pending: { xiaohongshu: { key: 'old' } } } }
  const result = await applyCovers({}, t, old.covers, () => assert.fail('unexpected cover action'))
  assert.deepEqual(result, { notes: [], issues: [] })
})
test('Each article cover adapter sends a JPEG only to its dedicated field', async () => {
  const p = await browser.newPage()
  const image = await p.evaluate(() => document.createElement('canvas').toDataURL('image/jpeg'))
  const fields = { p, frame: p.mainFrame() }
  const fixtures = {
    wechat:
      '<div id="js_cover_area" style="height:50px"><div class="js_cover_preview_new" style="height:30px"></div></div>',
    zhihu: '<div class="UploadPicture-wrapper"><input type=file class="UploadPicture-input"></div>',
    bilibili:
      '<div class="form-item"><span>自定义封面</span><div class="form-item-control"><div class="cover"><input type=file></div></div></div>',
    juejin: '<div class="coverselector_container"><input type=file></div>',
    csdn: '<div class="cover-upload"><input type=file></div>',
  }
  for (const [id, markup] of Object.entries(fixtures)) {
    await p.setContent('<input id="body-upload" type="file">' + markup)
    await p.evaluate(() => {
      const target =
        document.querySelector('#js_cover_area') || document.querySelector('input:not(#body-upload)')
      target.addEventListener(target.id ? 'drop' : 'change', (e) => {
        const file = (e.dataTransfer || target).files[0]
        window.lastCover = file.name
        const src = URL.createObjectURL(file)
        if (target.id) target.firstElementChild.style.backgroundImage = 'url(' + src + ')'
        else {
          const img = new Image()
          img.src = src
          target.parentElement.append(img)
        }
      })
    })
    const result = await applyCovers(
      fields,
      { id, managed: {} },
      { [id]: { image, width: 300, height: 150 } },
      () => {},
    )
    assert.deepEqual(result.issues, [], id)
    assert.equal(await p.evaluate(() => window.lastCover), id + '-300x150.jpg')
    assert.equal(await p.locator('#body-upload').evaluate((el) => el.files.length), 0)
  }
  await p.close()
})
test('Recognize real cover menus, bound crop steps and hidden previews, never generic confirmation', async () => {
  const p = await browser.newPage()
  p.setDefaultTimeout(3000)
  const image = await p.evaluate(() => document.createElement('canvas').toDataURL('image/jpeg'))
  const fixtures = {
    wechat:
      '<div id="js_cover_area"><button class="js_imagedialog" onclick="picker.hidden=false">从图片库选择</button><div style="height:50px" class="js_cover_preview_new" id="preview"></div></div><section id="picker" class="weui-desktop-dialog" hidden>选择图片<div class="weui-desktop-upload_global-media"><input type="file"></div><div class="weui-desktop-img-picker__item selected"><span class="weui-desktop-img-picker__img-title"></span></div><button onclick="picker.hidden=true;crop.hidden=false">下一步</button></section><div hidden id="crop" class="weui-desktop-dialog"><span>编辑封面</span><span>2.35:1</span><button onclick="done()">确认</button></div>',
    bilibili:
      '<div class="form-item"><span>自定义封面</span><div class="form-item-control"><div id="preview" class="selected-cover" style="height:50px"></div><button onclick="menu.hidden=false">添加封面</button></div></div><div hidden class="select-method" id="menu"><span>本地上传</span><input type=file hidden></div><div class="vui_dialog--content" id="crop" hidden><span>选择封面的截取位置</span><button onclick="done()">确定</button></div>',
    juejin: '<div class="coverselector_container" hidden><input type="file"></div>',
    zhihu:
      '<div><div id="preview"></div><label class="UploadPicture-wrapper"><input type=file class="UploadPicture-input"></label></div>',
  }
  for (const [id, html] of Object.entries(fixtures)) {
    await p.setContent(
      '<button onclick="window.sent=true">确认</button><button onclick="window.sent=true">确定并发布</button>' +
        html,
    )
    await p.evaluate(() => {
      const input = document.querySelector('input')
      window.count = 0
      window.done = () => {
        const crop = document.querySelector('#crop')
        if (crop) crop.hidden = true
        const el = document.querySelector('#preview')
        const url = URL.createObjectURL(input.files[0])
        if (!crop) {
          const img = new Image()
          img.src = url
          img.alt = '封面图'
          ;(el || input.parentElement).append(img)
        } else {
          el.hidden = false
          el.style.backgroundImage = 'url(' + url + ')'
        }
      }
      input.onchange = () => {
        window.count++
        const name = document.querySelector('.weui-desktop-img-picker__img-title')
        if (name) name.textContent = input.files[0].name
        else if (document.querySelector('#crop')) document.querySelector('#crop').hidden = false
        else window.done()
      }
    })
    const platform = { id, managed: {} }
    for (let i = 0; i < 2; i++) {
      const result = await applyCovers(
        { frame: p.mainFrame(), p },
        platform,
        { [id]: { image, width: 300, height: 150 } },
        () => {},
      )
      assert.deepEqual(result.issues, [], id)
    }
    assert.equal(await p.evaluate(() => window.count), 1, id)
    assert.ok(!(await p.evaluate(() => window.sent)))
  }
  await p.close()
})
test('Bilibili topic padding does not break draft verification', async () => {
  const p = await browser.newPage()
  const { state, knownFooter } = require('../lib/editor')
  await p.setContent(
    '<div><p>正文</p><p><a data-type="topic" data-label="AI"> #AI# </a> #AI Agent#</p></div>',
  )
  const got = await state(p.locator('div'), false)
  assert.equal(got.ordered, '正文#AI# #AI Agent#')
  assert.equal(
    knownFooter({ id: 'bilibili', managed: { footer: '#AI #AI Agent' } }, got, '正文', []),
    '#AI# #AI Agent#',
  )
  await p.close()
})
function area(id, title, button) {
  return (
    '<div class="new-layout-abc"><span>' +
    title +
    '</span><div class="content-child-abc"><div class="content-upload-abc"><button onclick="this.nextSibling.click()">' +
    button +
    '</button><input id="' +
    id +
    '" hidden type="file" accept="image/*" onchange="loaded(this)"></div></div></div>'
  )
}
const mockEditor =
  '<div class="article-title"><textarea maxlength="30"></textarea></div><div contenteditable="true" class="ProseMirror" style="min-height:60px"></div>' +
  area('feed', '文章头图', '点击上传图片') +
  area('profile', '封面设置', '点击上传封面图') +
  '<button onclick="window.sent=true">发布</button><dialog>裁剪<button onclick="accept()">确认</button></dialog><script>window.uploads=[];function preview(el){const img=new Image();img.src=URL.createObjectURL(el.files[0]);el.parentElement.append(img)}function loaded(el){uploads.push(el.files[0].name);if(el.id==="profile")document.querySelector("dialog").showModal();else preview(el)}function accept(){preview(document.querySelector("#profile"));document.querySelector("dialog").close()}</script>'

test('Local workbench groups crops, keeps two Douyin uploads separate and resumes after cropping', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draftflow-test-'))
  process.env.PORT = '0'
  process.env.DRAFTFLOW_DATA_DIR = dir
  const url = 'https://demo.feishu.cn/docx/testAbc123'
  const article = {
    title: '原题'.repeat(25),
    images: 0,
    count: 2,
    warnings: [],
    parts: [{ text: '正文', html: '<p>正文</p>', md: '正文' }],
  }
  fs.writeFileSync(
    path.join(dir, 'preview.json'),
    JSON.stringify({ article, url, id: 'test123', time: Date.now() }),
  )
  const ctx = await browser.newContext()
  await ctx.route('**/*', (r) => r.fulfill({ body: mockEditor, contentType: 'text/html;charset=utf-8' }))
  const editor = await ctx.newPage()
  await editor.goto('https://creator.douyin.com/article/edit')
  const server = require('../server').start(new Map([['douyin', editor]]))
  const p = await browser.newPage({ viewport: { width: 1366, height: 820 } })
  t.after(async () => {
    await p.close()
    await ctx.close()
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await onceIfNeeded(server)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.setDefaultTimeout(6500)
  const base = 'http://127.0.0.1:' + server.address().port
  await p.goto(base)
  await p.waitForSelector('#article h1')
  await p.fill('#subtitle', '特定短标题')
  await p.click('#setTopics')
  await p.click('#examples')
  assert.equal(await p.locator('#tagChips button').count(), 8)
  assert.match(await p.innerText('#compactTopics'), /#AIAgent/)
  await p.click('[data-tab=covers]')
  const choose = async (selector, color) => {
    const img = await p.evaluate((color) => {
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 300, 150)
      return canvas.toDataURL()
    }, color)
    const [picker] = await Promise.all([p.waitForEvent('filechooser'), p.click(selector)])
    await picker.setFiles({
      name: 'test.png',
      mimeType: 'image/png',
      buffer: Buffer.from(img.split(',')[1], 'base64'),
    })
    await p.waitForSelector('#doneOptions:enabled')
  }
  assert.equal(await p.locator('#coverRows [data-id=xiaohongshu]').count(), 0)
  await choose('[data-ids="douyin,douyinFeed"]', 'red')
  await p.waitForSelector('[data-id=douyin] img')
  await p.click('[data-id=douyin] [data-do=remove]')
  await p.locator('[data-id=douyinFeed]').getByText('复用到同组空位').click()
  assert.equal(
    await p.locator('[data-id=douyin] img').getAttribute('src'),
    await p.locator('[data-id=douyinFeed] img').getAttribute('src'),
  )
  await p.click('[data-id=douyinFeed] [data-do=remove]')
  await p.waitForSelector('[data-id=douyin] img')
  await choose('#mainCover', 'blue')
  await p.waitForSelector('[data-id=wechat] img')
  assert.equal(await p.locator('[data-id=douyinFeed] img').count(), 0)
  await choose('[data-id=douyinFeed] [data-do=choose]', 'green')
  await p.waitForSelector('[data-id=douyinFeed] img')
  const get = (id) => p.locator('[data-id=' + id + '] img').getAttribute('src')
  assert.notEqual(await get('douyin'), await get('douyinFeed'))
  const batch = await p.evaluate(() =>
    ['red', 'blue', 'green'].map((color, i) => {
      const c = document.createElement('canvas')
      if (i !== 1) {
        c.width = 90
        c.height = 120
      }
      const ctx = c.getContext('2d')
      ctx.fillStyle = color
      ctx.fillRect(0, 0, c.width, c.height)
      return c.toDataURL().split(',')[1]
    }),
  )
  await p.setInputFiles(
    '#threeImages',
    batch.map((buf, i) => ({
      name: i + '.png',
      mimeType: 'image/png',
      buffer: Buffer.from(buf, 'base64'),
    })),
  )
  await p.waitForSelector('#doneOptions:enabled')
  const home = await get('douyin'),
    feed = await get('douyinFeed')
  assert.notEqual(home, feed)
  assert.equal(await get('zhihu'), await get('bilibili'))
  await p.click('#swapVertical')
  assert.equal(home, await get('douyinFeed'))
  assert.equal(feed, await get('douyin'))
  await p.click('#doneOptions')
  await p.click('#all')
  await p.locator('.tile input[value=douyin]').check()
  const waitDone = async () => {
    await p.waitForSelector('#stop')
    await p.waitForSelector('#stop', { state: 'detached', timeout: 15000 })
  }
  await p.click('#start')
  await waitDone()
  assert.match(await p.innerText('#jobList'), /确认裁剪/)
  assert.equal(await editor.inputValue('textarea'), '特定短标题')
  await editor.click('dialog button')
  await p.click('[data-retry=douyin]')
  await waitDone()
  assert.match(await p.innerText('#jobList'), /待审核/)
  assert.deepEqual(await editor.evaluate(() => uploads), [
    'douyin-1080x1440.jpg',
    'douyinFeed-1080x1440.jpg',
  ])
  const saved = await (await p.request.get(base + '/api/settings/test123')).json()
  assert.equal(saved.covers.xiaohongshu, undefined)
  assert.equal(saved.covers.wechat.width, 1175)
  assert.equal(saved.covers.wechat.height, 500)
  for (const [slot, file] of [
    ['douyin', 'profile'],
    ['douyinFeed', 'feed'],
  ]) {
    const uploaded = await editor.locator('#' + file).evaluate(
      async (el) =>
        new Promise((resolve) => {
          const r = new FileReader()
          r.onload = () => resolve(r.result)
          r.readAsDataURL(el.files[0])
        }),
    )
    assert.equal(uploaded === saved.covers[slot].image, true)
  }
  await p.reload()
  await p.waitForFunction(() => document.querySelector('#coverCount').textContent === '7 个')
  await p.click('#all')
  await p.locator('.tile input[value=douyin]').check()
  await p.fill('#subtitle', '修改后短标题')
  await p.click('#start')
  await waitDone()
  assert.match(await p.innerText('#jobList'), /待审核/)
  assert.equal(await editor.inputValue('textarea'), '修改后短标题')
  assert.doesNotMatch(await editor.innerText('.ProseMirror'), /#/)
  assert.equal(await editor.evaluate(() => uploads.length), 2)
  assert.equal(ctx.pages().length, 1)
  assert.ok(!(await editor.evaluate(() => window.sent)))
  assert.ok(!fs.readFileSync(path.join(dir, 'history.json'), 'utf8').includes('base64'))
  assert.deepEqual(errors, [])
})
async function onceIfNeeded(server) {
  if (!server.listening) await once(server, 'listening')
}
