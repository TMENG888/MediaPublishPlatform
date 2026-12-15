const { setTimeout: sleep } = require('node:timers/promises')

const titleBase =
  'textarea[placeholder*="标题"],input[placeholder*="标题"],[contenteditable="true"][data-placeholder*="标题"],[contenteditable="true"][placeholder*="标题"]'
const titles = {
  wechat: '#title,.js_title',
  zhihu: '.WriteIndex-titleInput textarea,textarea.Input',
  bilibili: '.title-container textarea,.article-title input',
  juejin: 'input.title-input',
  csdn: '#txtTitle,.article-bar__title input',
  xiaohongshu: '.title-input input,.title-input textarea',
  douyin: '.article-title textarea',
}
const bodies = {
  wechat: '#content.EditorArea, .ProseMirror, #js_editor [contenteditable=true], .edui-body-container',
  zhihu: '.public-DraftEditor-content,.ProseMirror,.RichText-editor [contenteditable=true]',
  bilibili:
    '.ProseMirror,.ql-editor,.tiptap,#editor[contenteditable=true],.edui-body-container,.article-editor[contenteditable=true],.article-editor [contenteditable=true]',
  juejin: '.CodeMirror,.cm-content,.bytemd-editor textarea',
  csdn: '.cledit[contenteditable=true],.editor__inner .editor__content,.editor__inner [contenteditable=true],.CodeMirror,.cm-content,.markdown-editor textarea',
  xiaohongshu:
    '.tiptap,.ProseMirror,.ql-editor,.long-text-editor[contenteditable=true],.long-text-editor [contenteditable=true]',
  douyin:
    '.ProseMirror,.ql-editor,.public-DraftEditor-content,.article-editor[contenteditable=true],.article-editor [contenteditable=true]',
}

function trusted(p, t) {
  const url = new URL(p.url())
  return url.protocol === 'https:' && t.hosts.includes(url.hostname)
}
async function login(p) {
  if (/(\/\/(passport|accounts)\.|\/(signin|login|passport|captcha)([/?#]|$))/.test(p.url())) return true
  return p
    .evaluate(() =>
      /扫码登录|扫码登陆|短信登录|微信扫一扫，选择公众平台账号|验证码登录|登录后创作|请先登录|请完成安全验证|安全验证|拖动滑块|账号登录|密码登录/.test(
        document.body.innerText.slice(0, 2200),
      ),
    )
    .catch(() => false)
}
async function getFields(p, t) {
  if (!trusted(p, t)) return
  const title = p
    .locator(titles[t.id] + ',' + titleBase)
    .filter({ visible: true })
    .first()
  if (!(await title.count())) return
  const body = p.locator(bodies[t.id]).filter({ visible: true }).first()
  if (
    (await body.count()) &&
    (await body.evaluate(
      (el) => el.tagName !== 'IFRAME' && (el.isContentEditable || el.matches('textarea,.CodeMirror')),
    ))
  )
    return { title, body }
  if (['wechat', 'bilibili'].includes(t.id)) {
    for (const frame of p.frames().slice(1)) {
      if (!['about:blank', 'about:srcdoc', ''].includes(frame.url()) && !trusted(frame, t)) continue
      const editable = frame.locator('body[contenteditable=true]').first()
      if (await editable.isVisible()) return { title, body: editable }
    }
  }
}
async function isArticle(p, t) {
  if (!['douyin', 'xiaohongshu', 'bilibili'].includes(t.id)) return true
  const path = new URL(p.url()).pathname
  if (t.id === 'bilibili' && /\/(text|article|opus\/article)(\/|$)/.test(path)) return true
  if (/\/(article|long-text|longtext|long-article)(\/|$)/i.test(path)) return true
  return p.evaluate(
    () =>
      [
        ...document.querySelectorAll(
          '[aria-selected=true],.is-active,.active,[class*="active"],[class*="selected"],h1,h2,[class*="page-title"],[class*="header-title"]',
        ),
      ].some(
        (el) =>
          el.getClientRects().length &&
          /^(写长文|新建长文|长文编辑|文章投稿|写文章|发布文章|文章|长文|专栏投稿|专栏文章)$/.test(
            el.innerText?.trim(),
          ),
      ) || !!document.querySelector('.long-text-editor,.article-editor,.long-article-editor'),
  )
}
async function enter(page, t, remember) {
  let p = page,
    clicked = new Set()
  const deadline = Date.now() + 23000
  while (Date.now() < deadline) {
    if (p.isClosed()) throw Error('窗口已关闭，请重试。')
    if (await login(p)) return { state: 'login', detail: '请在平台窗口完成登录或验证，然后重试。' }
    if (!trusted(p, t)) {
      await sleep(450)
      continue
    }
    const fields = await getFields(p, t)
    if (fields && (await isArticle(p, t))) return { p, ...fields }
    if (!fields && t.entries) {
      for (const label of t.entries) {
        if (clicked.has(label)) continue
        const choice = p.getByText(label, { exact: true }).filter({ visible: true }).first()
        if (!(await choice.count())) continue
        // Article creation/navigation only. Never click a submit, save or publish control.
        if (
          !(await choice.evaluate((el) => {
            if (
              el.closest(
                'form,button[type=submit],[contenteditable=true],.submit,.publish-btn,.publish-button,[class*="submit-btn"]',
              )
            )
              return false
            if (/^发布/.test(el.innerText.trim()))
              return !!el.closest('[role=tab],[class*="tab"],[class*="menu"]')
            return true
          }))
        )
          continue
        clicked.add(label)
        const popup = p.waitForEvent('popup', { timeout: 1800 }).catch(() => null)
        await choice.click({ timeout: 3000 })
        const opened = await popup
        if (opened) {
          p = opened
          remember(p)
        }
        await sleep(750)
        break
      }
    }
    if (
      t.entries &&
      /视频投稿|上传视频|发布视频|上传图文|上传图片/.test(await p.locator('body').innerText()) &&
      !clicked.size &&
      Date.now() > deadline - 16000
    ) {
      return { state: 'skip', detail: '当前账号未找到文章入口，已跳过视频和图片投稿。' }
    }
    await sleep(500)
  }
  return { state: 'manual', detail: '未识别到文章编辑器。请在此窗口打开空白文章编辑页后重试。' }
}
const slim = (s) => s.replace(/[\s\u200b-\u200f\ufeff]/g, '')
async function value(field) {
  return field.evaluate((el) => el.CodeMirror?.getValue() ?? el.value ?? el.innerText ?? '')
}
async function state(body, md) {
  return body.evaluate((el, markdown) => {
    const text = el.CodeMirror?.getValue() ?? el.value ?? el.innerText ?? ''
    const srcs = markdown
      ? [...text.matchAll(/!\[[^\]]*\]\(([^)\s]+)/g)].map((m) => m[1])
      : [...el.querySelectorAll('img')].map((img) => (img.complete && img.naturalWidth ? img.src : ''))
    let ordered
    if (markdown) ordered = text.replace(/!\[[^\]]*\]\([^)]+\)/g, '\uFFFC')
    else {
      const copy = el.cloneNode(true)
      for (const img of copy.querySelectorAll('img')) img.replaceWith('\uFFFC')
      ordered = copy.textContent
    }
    return { text, srcs, ordered }
  }, md)
}
async function paste(body, part, md) {
  await body.evaluate(
    (body, { part, md }) => {
      const cm = body.CodeMirror
      if (cm) {
        cm.focus()
        cm.setCursor(cm.lineCount() - 1, cm.getLine(cm.lineCount() - 1).length)
      } else {
        body.focus()
        if (body.tagName === 'TEXTAREA') body.setSelectionRange(body.value.length, body.value.length)
        else {
          const range = document.createRange()
          range.selectNodeContents(body)
          range.collapse(false)
          const sel = getSelection()
          sel.removeAllRanges()
          sel.addRange(range)
        }
      }
      const dt = new DataTransfer()
      let chunk = md ? '\n\n' + part.md + '\n\n' : part.text
      if (part.image) {
        const [meta, payload] = part.image.split(',')
        const type = meta.slice(5, -7)
        const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0))
        dt.items.add(new File([bytes], type === 'image/png' ? 'article.png' : 'article.jpg', { type }))
      } else {
        if (md && cm) {
          cm.replaceSelection(chunk, 'end', 'paste')
          return
        }
        dt.setData('text/plain', chunk)
        if (!md) dt.setData('text/html', part.html)
      }
      const target = cm ? cm.getInputField() : body
      const native = target.dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData: dt,
          cancelable: true,
          bubbles: true,
          composed: true,
        }),
      )
      if (native && !part.image)
        document.execCommand(md ? 'insertText' : 'insertHTML', false, md ? chunk : part.html)
    },
    { part, md },
  )
}
async function fill({ title, body }, t, article, check = () => {}, show = () => {}) {
  const md = !!t.markdown
  check()
  if (slim(await value(title)) || slim(await value(body)) || (await state(body, md)).srcs.length)
    throw Error('检测到已有内容，未覆盖。请先打开一篇空白文章。')
  const limit = await title.evaluate((el) => el.maxLength)
  if (limit > 0 && limit < article.title.length)
    throw Error('标题超过平台的 ' + limit + ' 字限制，请缩短原文标题后重试。')
  check()
  await title.fill(article.title)
  await sleep(250)
  if (slim(await value(title)) !== slim(article.title)) throw Error('标题被平台截断，请在编辑页检查。')
  let images = 0,
    expected = ''
  for (const part of article.parts) {
    check()
    show('正在填写正文，已核对 ' + images + ' / ' + article.images + ' 张图片')
    if (part.image) {
      images++
      expected += '\uFFFC'
    } else expected += slim(md ? part.md : part.text)
    await paste(body, part, md)
    const until = Date.now() + (part.image ? 30000 : 4800)
    let ok = false
    do {
      await sleep(350)
      check()
      const got = await state(body, md)
      const actual = slim(got.ordered)
      const visible = got.srcs.length === images && got.srcs.every((src) => /^https?:\/\//.test(src))
      if (visible && actual === expected) {
        ok = true
        break
      }
    } while (Date.now() < until)
    if (!ok)
      throw Error(
        part.image
          ? '第 ' + images + ' 张图未确认上传。已暂停，请核对图片和后续段落。'
          : '编辑器返回的正文与原文有差异，已暂停，请检查后续段落。',
      )
  }
  check()
  if (slim(await value(title)) !== slim(article.title)) throw Error('标题已变化，请人工检查。')
  return { state: 'review', detail: '已核对标题、正文和图片位置，请在编辑页审核排版。' }
}
module.exports = { enter, fill, trusted, getFields, isArticle }
