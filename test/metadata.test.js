const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright-core')
const { getFields } = require('../lib/routes')
const { pickPage } = require('../lib/reuse')
const { finishMetadata, openSettings, categoryFor, excerpt } = require('../lib/metadata')
const { normalizeOptions, optionKey } = require('../lib/options')
const platforms = require('../lib/platforms')
const doc = { title: 'AI 设计模式', parts: [{ text: '正文', md: '正文' }], images: 0 }
const noop = () => {}
let browser
before(async () => {
  browser = await chromium.launch({ channel: process.env.TEST_BROWSER || 'chrome' })
})
after(async () => {
  await browser?.close()
})
async function make(id, html) {
  const t = { ...platforms.find((x) => x.id === id), managed: {} }
  const p = await browser.newPage()
  p.setDefaultTimeout(2800)
  await p.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/cover.jpg')
      return route.fulfill({
        contentType: 'image/png',
        body: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          'base64',
        ),
      })
    if (url.pathname.endsWith('/mdeditor/saveArticle'))
      return route.fulfill({ json: { code: 200, data: { articleId: 1234 } } })
    return route.fulfill({ contentType: 'text/html;charset=utf-8', body: html })
  })
  await p.goto(
    id === 'csdn'
      ? 'https://editor.csdn.net/md/?articleId=1234'
      : 'https://juejin.cn/editor/drafts/1234',
  )
  return { p, t, fields: { p, ...(await getFields(p, t)) } }
}
const csEditor =
  '<div class="article-bar__title-display">AI 设计模式</div><input class="article-bar__title" hidden value="AI 设计模式"><div class="nav-tab-group"><button class="nav-tab-btn">Markdown</button></div><pre class="editor__inner" hidden contenteditable="false">正文</pre>'
const csForm =
  csEditor +
  '<div class="panel stat-panel"><div class="operate-box"><div class="save-message">文章已保存12:59</div><button class="btn-save">保存草稿</button><button class="btn-publish" onclick="document.querySelector(\'.modal__publish-article\').hidden=false">发布文章</button></div></div>' +
  '<section hidden class="modal__publish-article"><div class="form-tag-box"><div class="mark_selection_title_el_tag"><span class="el-tag">设计模式</span><button class="tag__btn-tag" onclick="picker.hidden=false">添加文章标签</button></div>' +
  '<div hidden class="mark_selection_box" id="picker"><span class="mark_selection_hint">还可添加1个标签</span><div class="mark_selection_box_header"><div class="el-autocomplete"><input></div></div><ul class="el-autocomplete-suggestion"><li role="option">AI技术</li><li role="option" id="choose">ai</li></ul><button class="modal__close-button" title="关闭" onclick="picker.hidden=true">关闭</button></div></div>' +
  '<div class="preview-box"><img class="preview"><div class="cover-upload-box"><input type="file" onchange="crop.hidden=false"></div><div hidden id="crop" class="vue-image-crop-upload">图片编辑 封面图预览<img src="/cover.jpg" class="vicp-img"><div class="vicp-operate"><div class="vicp-operate-btn" onclick="accept()">确认上传</div></div></div></div>' +
  '<div class="publish-article-modal__footer"><button onclick="storeDraft()">保存为草稿</button><button onclick="window.posted=true">定时发布</button><button onclick="window.posted=true">发布文章</button></div></section>' +
  '<script>window.saved=0;choose.onclick=()=>{const el=document.createElement("span");el.className="el-tag";el.innerText="ai";document.querySelector(".mark_selection_title_el_tag").append(el)};function accept(){crop.hidden=true;document.querySelector(".preview").src="/cover.jpg";document.querySelector(".preview-box").classList.add("hasImg")}function storeDraft(){window.saved++;fetch("/mdeditor/saveArticle",{method:"POST"})}</script>'

test('CSDN preview is reused. Settings preserve tags and pick cover and save only to the draft with unchanged timestamp', async () => {
  const { p, t, fields } = await make('csdn', csForm)
  assert.equal(fields.previewOnly, true)
  assert.equal((await pickPage(t, doc, p, [p], true)).complete, true)
  const image = await p.evaluate(() => document.createElement('canvas').toDataURL('image/jpeg'))
  const prefs = normalizeOptions({ tags: ['AI'], covers: { csdn: { image, width: 300, height: 150 } } })
  for (let i = 0; i < 2; i++) {
    const result = await finishMetadata(fields, t, doc, prefs, noop, noop)
    assert.deepEqual(result.issues, [])
    assert.match(result.notes.join(''), /已保存到草稿箱/)
    assert.deepEqual(await p.locator('.el-tag').allInnerTexts(), ['设计模式'])
    assert.equal(await p.locator('#picker').isVisible(), false)
    assert.equal(await p.evaluate(() => window.saved), i + 1)
    assert.ok(!(await p.evaluate(() => window.posted)))
  }
  await p.close()
})
test('CSDN never treats an unscoped publish control as the toolbar, or saves a different article', async () => {
  const { p, t, fields } = await make(
    'csdn',
    csEditor + '<button class="btn-publish" onclick="window.posted=true">发布文章</button>',
  )
  await assert.rejects(openSettings(fields, t, noop), /独立的文章设置入口/)
  await assert.rejects(
    finishMetadata(fields, t, { ...doc, title: '其他文章' }, normalizeOptions(), noop, noop),
    /变化/,
  )
  assert.ok(!(await p.evaluate(() => window.posted)))
  await p.close()
})
test('Juejin fills category and summary without selecting tags, leaves confirmation alone', async () => {
  const html =
    '<input class="title-input" value="AI 设计模式"><div class="bytemd-editor"><textarea>正文</textarea></div>' +
    '<header class="editor-header"><div class="status-text">保存成功</div><div class="publish-popup"><button class="xitu-btn" onclick="settings.hidden=false">发布</button><div hidden class="panel" id="settings"><div class="title">发布文章</div>' +
    '<div class="category-list"><div class="item" onclick="this.classList.add(\'active\')">人工智能</div></div>' +
    '<div class="form-item">添加标签<div class="byte-select__wrap" onclick="dropdown.hidden=false"><input class="byte-select__input"></div></div>' +
    '<textarea></textarea><button onclick="window.posted=true">确定并发布</button></div></div></header>' +
    '<div class="byte-select-dropdown tag-select-add-margin" id="dropdown" hidden><li class="byte-select-option" onclick="choose(this)">人工智能</li></div><script>function choose(el){const tag=document.createElement("span");tag.innerText=el.innerText;tag.className="byte-select__tag";document.querySelector(".form-item").append(tag);dropdown.hidden=true}</script>'
  const { p, t, fields } = await make('juejin', html)
  const prefs = normalizeOptions({ tags: ['人工智能'], summary: '自定义摘要' })
  const result = await finishMetadata(fields, t, doc, prefs, noop, noop)
  assert.deepEqual(result.issues, [])
  assert.equal(await p.locator('.category-list .active').innerText(), '人工智能')
  assert.equal(await p.locator('.panel textarea').inputValue(), '自定义摘要')
  assert.deepEqual(await p.locator('.byte-select__tag').allInnerTexts(), [])
  assert.equal(await p.locator('#dropdown').isVisible(), false)
  assert.ok(!(await p.evaluate(() => window.posted)))
  await p.close()
})
test('Category and summary options affect Juejin only and respect length limits', () => {
  const a = normalizeOptions(),
    b = normalizeOptions({ summary: '摘要', category: '人工智能' })
  assert.equal(optionKey(a, 'csdn'), optionKey(b, 'csdn'))
  assert.notEqual(optionKey(a, 'juejin'), optionKey(b, 'juejin'))
  assert.throws(() => normalizeOptions({ summary: '字'.repeat(101) }))
  assert.equal(categoryFor(doc), '人工智能')
  assert.equal(categoryFor({ title: '日记', parts: [] }), '')
  assert.equal(
    excerpt({ parts: [{ text: '这是一个完整的句子，需要在这里保留句号。' + '文'.repeat(120) }] }),
    '这是一个完整的句子，需要在这里保留句号。',
  )
})
