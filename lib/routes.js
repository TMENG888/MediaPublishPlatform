const { setTimeout: sleep } = require('node:timers/promises')

const titleBase =
  'textarea[placeholder*="标题"],input[placeholder*="标题"],[contenteditable=true][data-placeholder*="标题"],[contenteditable=true][placeholder*="标题"]'
const titles = {
  wechat: '.title-editor__input [contenteditable=true],#title,.js_title',
  zhihu: '.WriteIndex-titleInput textarea,.WriteIndex-titleInput [contenteditable=true],textarea.Input',
  bilibili: '.title-input__inner,.title-container textarea,.article-title input',
  juejin: 'input.title-input',
  csdn: '#txtTitle,input.article-bar__title,.article-bar__title input',
  xiaohongshu:
    'textarea[aria-label="长文标题"],.title-input input,.title-input textarea,.title-input[contenteditable=true]',
  douyin: '.article-title textarea',
}
const bodies = {
  wechat:
    '.rich_media_content .ProseMirror,#content.EditorArea,.ProseMirror:not([data-placeholder*="标题"]),#js_editor [contenteditable=true],.edui-body-container',
  zhihu:
    '.public-DraftEditor-content,.ProseMirror,.RichText-editor [contenteditable=true],.DraftEditor-editorContainer [contenteditable=true],.WriteIndex-content [contenteditable=true]',
  bilibili:
    '.ProseMirror,.ql-editor,.tiptap,#editor[contenteditable=true],.edui-body-container,.article-editor[contenteditable=true],.article-editor [contenteditable=true]',
  juejin: '.CodeMirror,.cm-content,.bytemd-editor textarea',
  csdn: 'pre.editor__inner[contenteditable=true],.cledit[contenteditable=true],.editor__inner .editor__content,.editor__inner [contenteditable=true],.CodeMirror,.cm-content,.markdown-editor textarea',
  xiaohongshu:
    '[aria-label="长文正文"][contenteditable=true],.tiptap,.ProseMirror,.ql-editor,.long-text-editor[contenteditable=true],.long-text-editor [contenteditable=true],[class*=long-article] [contenteditable=true]',
  douyin:
    '.ProseMirror,.ql-editor,.public-DraftEditor-content,.article-editor[contenteditable=true],.article-editor [contenteditable=true]',
}
function trusted(p, t) {
  try {
    const u = new URL(p.url())
    return u.protocol === 'https:' && t.hosts.includes(u.hostname)
  } catch {
    return false
  }
}
async function login(p) {
  const url = new URL(p.url())
  if (
    /^(passport|accounts)\./.test(url.hostname) ||
    /\/(signin|login|passport|captcha)(\/|$)/.test(url.pathname)
  )
    return true
  return p
    .evaluate(() =>
      /扫码登录|扫码登陆|短信登录|微信扫一扫，选择公众平台账号|验证码登录|登录后创作|请先登录|请完成安全验证|拖动滑块|账号登录|密码登录/.test(
        document.body?.innerText.slice(0, 2200),
      ),
    )
    .catch(() => false)
}
async function editable(frame, selectors, exclude) {
  const nodes = frame.locator(selectors).filter({ visible: true })
  const index = await nodes.evaluateAll(
    (list, exclude) =>
      list.findIndex(
        (el) =>
          (el.isContentEditable ||
            el.matches('input:not([readonly]),textarea:not([readonly]),.CodeMirror')) &&
          !(exclude && el.closest('.title-editor__input,.title-input,[data-placeholder*="标题"]')) &&
          el.getBoundingClientRect().height > 3,
      ),
    exclude,
  )
  return index === -1 ? null : nodes.nth(index)
}
async function getFields(p, t) {
  if (!trusted(p, t)) return
  const frames = [p.mainFrame()]
  if (t.id === 'bilibili')
    frames.unshift(
      ...p
        .frames()
        .slice(1)
        .filter(
          (f) => trusted(f, t) && /\/(read-editor|article|text)\b/.test(new URL(f.url()).pathname),
        ),
    )
  for (const frame of frames) {
    let title = await editable(frame, titles[t.id] + ',' + titleBase, false)
    let display
    if (t.id === 'csdn' && (await frame.locator('input.article-bar__title').count())) {
      display = frame.locator('.article-bar__title-display').filter({ visible: true }).first()
      title = frame.locator('input.article-bar__title').first()
      if (!(await display.count()) && !(await title.isVisible())) continue
    }
    if (!title) continue
    const body = await editable(frame, bodies[t.id], true)
    if (
      !body &&
      t.id === 'csdn' &&
      (await frame
        .locator('.nav-tab-group .nav-tab-btn')
        .filter({ hasText: /^\s*Markdown\s*$/ })
        .count()) === 1
    ) {
      // In CSDN's preview tab the underlying Markdown still identifies the draft.
      const source = frame.locator('pre.editor__inner[contenteditable=false]')
      if ((await source.count()) === 1) return { title, body: source, frame, display, previewOnly: true }
    }
    if (body) {
      const handle = await body.elementHandle()
      const distinct = await title.evaluate(
        (el, other) => el !== other && !el.contains(other) && !other.contains(el),
        handle,
      )
      await handle.dispose()
      if (distinct) return { title, body, frame, display }
    }
    if (['wechat', 'bilibili'].includes(t.id)) {
      for (const f of p.frames().slice(1)) {
        if (!['about:blank', 'about:srcdoc', ''].includes(f.url()) && !trusted(f, t)) continue
        const editor = f.locator('body[contenteditable=true]').first()
        if (await editor.isVisible()) return { title, body: editor, frame: f, display }
      }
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
      ) ||
      [...document.querySelectorAll('.long-text-editor,.article-editor,.long-article-editor')].some(
        (el) => el.getClientRects().length,
      ),
  )
}
async function navigate(p, t) {
  await p.bringToFront()
  if (
    trusted(p, t) &&
    t.id === 'xiaohongshu' &&
    (await p.locator('.creator-tab.active').filter({ hasText: '写长文' }).count())
  )
    return
  // Do not navigate away from a possible unsaved draft on a retry.
  if (await getFields(p, t).catch(() => null)) return
  if (
    trusted(p, t) &&
    (await p.locator('[contenteditable=true]:visible').count()) &&
    (await isArticle(p, t))
  )
    return
  try {
    await p.goto(t.url, { waitUntil: 'commit', timeout: 28000 })
  } catch (e) {
    if (!trusted(p, t) && !(await login(p))) throw e
  }
  await p.waitForLoadState('domcontentloaded', { timeout: 7500 }).catch(() => {})
  await sleep(900)
}
async function closeTemplatePicker(p, t) {
  if (t.id !== 'csdn' || !trusted(p, t)) return
  const picker = p
    .locator('[role="dialog"]:visible')
    .filter({ hasText: /模[版板]库/ })
    .filter({ hasText: '添加到正文' })
  const close = picker.locator('button.modal__close-button[title="关闭"]:visible').first()
  if (await close.count()) {
    await close.click({ timeout: 2500 })
    await picker.first().waitFor({ state: 'hidden', timeout: 3000 })
  }
}
async function enter(page, t, remember = () => {}, stop = () => false) {
  let p = page
  const initial = new Set(page.context().pages())
  const clicked = new Set()
  const started = Date.now()
  let loginSince
  while (Date.now() - started < 30000) {
    if (stop()) throw Error('任务已停止。')
    // Some creator portals launch a new page with no opener or open it after a slow redirect.
    const popup = page
      .context()
      .pages()
      .find((q) => !initial.has(q) && trusted(q, t) && !q.isClosed())
    if (popup) {
      p = popup
      initial.add(p)
      remember(p)
      await p.bringToFront()
    }
    if (p.isClosed()) throw Error('窗口已关闭，请重试。')
    if (await login(p)) {
      loginSince ||= Date.now()
      if (Date.now() - loginSince > 1600)
        return { state: 'login', detail: '请在平台窗口完成登录或验证，再点重试。' }
      await sleep(350)
      continue
    }
    loginSince = null
    if (!trusted(p, t)) {
      await sleep(350)
      continue
    }
    await closeTemplatePicker(p, t)
    const fields = await getFields(p, t).catch(() => null)
    if (fields && (await isArticle(p, t))) return { p, ...fields }
    if ((!fields || t.id === 'xiaohongshu') && t.entries) {
      for (const label of t.entries) {
        if (clicked.has(label)) continue
        const options = p.getByText(label, { exact: true }).filter({ visible: true })
        const index = await options.evaluateAll((nodes) =>
          nodes.findIndex((el) => {
            const rect = el.getBoundingClientRect()
            return (
              rect.right > 0 &&
              rect.left < innerWidth &&
              rect.bottom > 0 &&
              rect.top < innerHeight &&
              getComputedStyle(el).visibility === 'visible'
            )
          }),
        )
        const choice = options.nth(Math.max(index, 0))
        if (!(await choice.count())) continue
        if (
          !(await choice
            .evaluate((el, id) => {
              const label = el.innerText.trim()
              if (id === 'xiaohongshu' && label === '开始写作') {
                return (
                  [
                    ...document.querySelectorAll('.creator-tab.active,[role=tab][aria-selected=true]'),
                  ].some((tab) => tab.innerText.trim() === '写长文') &&
                  !!el.closest('button') &&
                  document.body.innerText.includes('新建文章')
                )
              }
              if (id === 'xiaohongshu' && el.closest('.creator-tab.active')) return false
              if (
                id === 'xiaohongshu' &&
                document.querySelector('[contenteditable=true]')?.innerText.trim()
              )
                return false
              if (
                el.closest(
                  'form,[contenteditable=true],.submit,.publish-btn,.publish-button,[class*="submit-btn"]',
                )
              )
                return false
              if (label === '我要发文')
                return (
                  id === 'douyin' &&
                  location.pathname.endsWith('/upload') &&
                  [
                    ...document.querySelectorAll(
                      '[class*=tab-item][class*=active],[role=tab][aria-selected=true]',
                    ),
                  ].some((tab) => tab.innerText.trim() === '发布文章')
                )
              if (/^发布/.test(label)) return !!el.closest('[role=tab],[class*="tab"],[class*="menu"]')
              if (label === '文章' && id === 'wechat')
                return !!el.closest('[class*="creation"],[class*="create"],[class*="menu"]')
              return !el.closest('button[type=submit]')
            }, t.id)
            .catch(() => false))
        )
          continue
        if (stop()) throw Error('任务已停止。')
        try {
          await choice.click({ timeout: 3000 })
        } catch {
          continue
        }
        clicked.add(label)
        await sleep(750)
        break
      }
    }
    if (
      t.entries &&
      !clicked.size &&
      Date.now() - started > 10000 &&
      !(t.id === 'xiaohongshu' && (await p.getByText('写长文', { exact: true }).count())) &&
      /视频投稿|上传视频|发布视频|上传图文|上传图片/.test(await p.locator('body').innerText())
    )
      return { state: 'skip', detail: '当前账号未找到文章入口，已跳过视频和图片投稿。' }
    await sleep(450)
  }
  return {
    state: 'manual',
    detail: t.name + '未识别到可编辑的文章标题和正文。请确认已打开空白文章并关闭引导弹窗后重试。',
  }
}
module.exports = { enter, navigate, trusted, getFields, isArticle, closeTemplatePicker }
