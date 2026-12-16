const { setTimeout: sleep } = require('node:timers/promises')
const { enter, navigate, trusted, getFields, isArticle } = require('./routes')
const slim = (s) => s.replace(/[\s\u200b-\u200f\ufeff]/g, '')
async function value(field) {
  return field.evaluate((el) => el.CodeMirror?.getValue() ?? el.value ?? el.innerText ?? '')
}
async function state(body, md) {
  return body.evaluate((el, markdown) => {
    const text = el.CodeMirror?.getValue() ?? el.value ?? el.innerText ?? ''
    const srcs = markdown
      ? [...text.matchAll(/!\[[^\]]*\]\(([^)\s]+)/g)].map((m) => m[1])
      : [...el.querySelectorAll('img:not(.ProseMirror-separator)')].map((img) =>
          img.complete && img.naturalWidth ? img.src : '',
        )
    let ordered
    const warnings = []
    if (markdown) ordered = text.replace(/!\[[^\]]*\]\([^)]+\)/g, '\uFFFC')
    else {
      const copy = el.cloneNode(true)
      copy.querySelectorAll('a[data-type=topic][data-label]').forEach((anchor) => {
        anchor.textContent = anchor.textContent.replace(/\u202f/g, '')
      })
      copy
        .querySelectorAll(
          '.editor_content_placeholder,.ProseMirror-widget,.ProseMirror-trailingBreak,.ProseMirror-separator,.eva3-image-caption.is-placeholder,.eva3-code-block-line-number,.node-image button,figcaption.Image-caption.is-placeholder',
        )
        .forEach((el) => el.remove())
      copy
        .querySelectorAll(
          '[data-long-note-image] .long-note-image-status[hidden], [data-long-note-image] .long-note-image-limit',
        )
        .forEach((el) => el.remove())
      for (const [index, img] of [...copy.querySelectorAll('img')].entries()) {
        const tip = img.closest('.node-image')?.querySelector('[class*="watermarkTip"]')
        if (tip) {
          warnings.push('第 ' + (index + 1) + ' 张图：' + tip.textContent.trim())
          tip.remove()
        }
        img.replaceWith('\uFFFC')
      }
      ordered = copy.textContent
    }
    const sizes = [...el.querySelectorAll('img:not(.ProseMirror-separator)')].map((img) => [
      Number(img.dataset.rawwidth) || img.naturalWidth,
      Number(img.dataset.rawheight) || img.naturalHeight,
    ])
    return { srcs, ordered, warnings, sizes }
  }, md)
}
async function focusZhihuEnd(body) {
  // Draft.js can retain a selected image after Ctrl+End. Click the final line to update
  // its own selection before asking the uploader to insert the next picture.
  const line = body.locator('div.public-DraftStyleDefault-block').last()
  await line.scrollIntoViewIfNeeded()
  const position = await line.evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    const rect = el.getBoundingClientRect(),
      last = [...range.getClientRects()].at(-1)
    return {
      x: Math.max(1, Math.min(rect.width - 2, (last?.right ?? rect.x) - rect.x - 3)),
      y: Math.max(
        1,
        Math.min(
          rect.height - 1,
          (last ? last.top + last.height / 2 : rect.top + rect.height / 2) - rect.top,
        ),
      ),
    }
  })
  await line.click({ position })
  await body.page().keyboard.press('End')
  await sleep(380)
  if (
    !(await line.evaluate((el) => {
      const sel = getSelection()
      if (!sel.isCollapsed || !el.contains(sel.anchorNode)) return false
      const range = document.createRange()
      range.selectNodeContents(el)
      range.setStart(sel.anchorNode, sel.anchorOffset)
      return !range.toString().trim()
    }))
  )
    throw Error('知乎光标未落在正文末尾，已暂停以保留现有内容。')
}
// In Bilibili's editor Ctrl+End can land before a trailing, non-editable
// image. Enter on a verified last-image selection creates a paragraph after it.
async function focusBiliEnd(body) {
  const image = body.locator(':scope > .eva3-enhanced-image-wrapper:last-child img.eva3-image-content')
  if (!(await image.count())) return false
  await image.click({ position: { x: 8, y: 8 }, timeout: 3500 })
  await sleep(180)
  const selected = await body.evaluate((el) => {
    const sel = getSelection()
    if (
      document.activeElement !== el ||
      !sel.rangeCount ||
      !el.lastChild?.matches?.('.eva3-enhanced-image-wrapper')
    )
      return false
    const range = sel.getRangeAt(0)
    return (
      range.startContainer === el &&
      range.endContainer === el &&
      range.startOffset === el.childNodes.length - 1 &&
      range.endOffset === el.childNodes.length
    )
  })
  if (!selected) throw Error('B 站末图未选中，已暂停以免图文错位。')
  await body.page().keyboard.press('Enter')
  await sleep(200)
  if (
    !(await body.evaluate((el) => {
      const sel = getSelection(),
        last = el.lastElementChild
      return (
        sel.isCollapsed &&
        last?.matches('p') &&
        last.contains(sel.anchorNode) &&
        last.previousElementSibling?.matches('.eva3-enhanced-image-wrapper') &&
        !last.textContent.trim()
      )
    }))
  )
    throw Error('B 站未能在图片后定位正文，请检查末图。')
  return true
}
async function paste(body, part, md, platform, imageNumber) {
  if (platform.id === 'zhihu' && (await body.locator('div.public-DraftStyleDefault-block').count())) {
    await focusZhihuEnd(body)
  } else if (await body.evaluate((el) => el.isContentEditable)) {
    if (platform.id !== 'bilibili' || !(await focusBiliEnd(body))) {
      await body.focus()
      await body.press('Control+End')
      await sleep(110)
    }
  }
  const name = 'article-' + imageNumber + (part.image?.startsWith('data:image/jpeg') ? '.jpg' : '.png')
  if (part.image && platform.id === 'zhihu') {
    const input = body.page().locator('.PostEditor input[multiple][type=file][accept^="image"]')
    if ((await input.count()) === 1) {
      await input.setInputFiles({
        name,
        mimeType: part.image.slice(5, part.image.indexOf(';')),
        buffer: Buffer.from(part.image.split(',')[1], 'base64'),
      })
      return
    }
  }
  if (
    part.image &&
    platform.id === 'xiaohongshu' &&
    (await body.evaluate((el) => el.matches('[aria-label="长文正文"]')))
  ) {
    const p = body.page()
    const button = p.locator('.article-toolbar button[aria-label="插入图片"]')
    const [chooser] = await Promise.all([
      p.waitForEvent('filechooser', { timeout: 6000 }),
      button.click(),
    ])
    await chooser.setFiles({
      name,
      mimeType: part.image.slice(5, part.image.indexOf(';')),
      buffer: Buffer.from(part.image.split(',')[1], 'base64'),
    })
    return
  }
  await body.evaluate(
    (body, { part, md, name }) => {
      const cm = body.CodeMirror
      if (cm) {
        cm.focus()
        cm.setCursor(cm.lineCount() - 1, cm.getLine(cm.lineCount() - 1).length)
      } else {
        body.focus()
        if (body.tagName === 'TEXTAREA') body.setSelectionRange(body.value.length, body.value.length)
        else if (!body.matches('.ProseMirror,.public-DraftEditor-content,.editor__inner')) {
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
        dt.items.add(new File([bytes], name, { type }))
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
    { part, md, name },
  )
}

const { chooseTitle } = require('../public/rules')
function plan(t, article, max) {
  let parts = article.parts,
    note = ''
  const { title, shorter, limit, manual, cut } = chooseTitle(t.id, article.title, t.subtitle, max)
  const accepted = [title]
  if (shorter) {
    const clause = article.title.split(/[：:，,。！!？?｜|]/)[0]
    if (t.id === 'douyin' && clause.length >= 5 && clause.length <= limit) accepted.push(clause)
    if (t.id === 'douyin' && (clause.length < 5 || clause.length > limit))
      accepted.push(article.title.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…')
    if (t.managed?.title) accepted.push(t.managed.title)
    const txt = article.title
    const escaped = txt.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    parts = [{ html: '<h2>' + escaped + '</h2>', text: txt, md: '## ' + txt }, ...parts]
    note =
      '标题限 ' +
      limit +
      ' 字，' +
      (manual ? (cut ? '副标题已截取' : '已用副标题') : '已截取原题') +
      '，完整原题保留在正文首行。'
  }
  return { title, parts, note, accepted }
}
const segment = (part, md) => (part.image ? '\uFFFC' : slim(md ? part.md : part.text))
function verifyImages(got, article, t) {
  if (!['zhihu', 'xiaohongshu', 'douyin', 'wechat', 'bilibili'].includes(t.id)) return
  const images = article.parts.filter((part) => part.image)
  for (const [i, [w, h]] of got.sizes.entries()) {
    const img = images[i]?.image
    if (!img?.startsWith('data:image/png;') || !w || !h) continue
    const header = Buffer.from(img.split(',')[1].slice(0, 36), 'base64')
    if (header.length < 24) continue
    const width = header.readUInt32BE(16),
      height = header.readUInt32BE(20)
    if (Math.abs(w / h / (width / height) - 1) > 0.015)
      throw Error('第 ' + (i + 1) + ' 张图片比例与原稿不符，已暂停，请核对图片顺序。')
  }
}
async function retryImage(body, t) {
  if (t.id !== 'zhihu') return false
  const failed = body.locator('.Editable-imageUploader-status.is-error:visible')
  if ((await failed.count()) !== 1) return false
  await failed.hover()
  const retry = failed.getByText('重试', { exact: true })
  if (!(await retry.isVisible())) return false
  await retry.click()
  return true
}
const confirmed = (got, expected, inline) =>
  slim(got.ordered) === expected &&
  got.srcs.length === expected.split('\uFFFC').length - 1 &&
  got.srcs.every((src, i) => /^https?:\/\//.test(src) || (src && inline?.[i] === src))
function knownFooter(t, got, expected, inline) {
  const old = t.managed?.footer || ''
  const variants = [old, t.managed?.pendingFooter]
  if (t.id === 'bilibili' && old && !old.endsWith('#')) variants.push(old.split(' #').join('# #') + '#')
  return variants.find((text) => text && confirmed(got, expected + slim(text), inline)) || ''
}
async function fill(
  { title, body, display },
  t,
  article,
  check = () => {},
  show = () => {},
  resume = false,
) {
  const md = !!t.markdown
  check()
  const draft = plan(t, article, await title.evaluate((el) => el.maxLength))
  const inline =
    t.id === 'bilibili' ? article.parts.filter((part) => part.image).map((part) => part.image) : null
  let before = await state(body, md)
  const raw = await value(title)
  const blank = !slim(raw) || (t.id === 'csdn' && raw === '【无标题】')
  let images = 0,
    start = 0,
    expected = ''
  const segments = draft.parts.map((part) => segment(part, md))
  if (!blank || slim(before.ordered) || before.srcs.length) {
    if (!resume || !draft.accepted.some((text) => slim(raw) === slim(text)))
      throw Error('检测到已有内容，未覆盖。请先打开一篇空白文章。')
    if (t.id === 'zhihu' && (await body.locator('.Editable-imageUploader').count())) {
      const deadline = Date.now() + 65000
      let retried = false
      while (Date.now() < deadline && (await body.locator('.Editable-imageUploader').count())) {
        check()
        if (!retried) retried = await retryImage(body, t)
        await sleep(750)
      }
      before = await state(body, md)
    }
    const full = segments.join('')
    const recognized = knownFooter(t, before, full, inline)
    const tail = slim(recognized)
    if (tail && slim(before.ordered) === full + tail) {
      t.managed.footer = recognized
      start = segments.length
      expected = full + tail
    }
    while (start < segments.length && expected.length < slim(before.ordered).length) {
      expected += segments[start]
      if (draft.parts[start++].image) images++
    }
    if (!confirmed(before, expected, inline))
      throw Error('已填写部分和原文不一致，未继续追加，请检查当前编辑页。')
    verifyImages(before, article, t)
  }
  if (blank || slim(raw) !== slim(draft.title)) {
    check()
    if (display && (await display.isVisible())) await display.click()
    await title.fill(draft.title)
    if (t.id === 'csdn') await title.blur()
    await sleep(420)
    if (slim(await value(title)) !== slim(draft.title)) throw Error('标题被平台截断，请在编辑页检查。')
  }
  if (t.managed) t.managed.title = draft.title
  for (let i = start; i < draft.parts.length; i++) {
    check()
    const part = draft.parts[i]
    show('正在填写正文，已核对 ' + images + ' / ' + article.images + ' 张图片')
    if (part.image) images++
    expected += segments[i]
    await paste(body, part, md, t, images)
    const until = Date.now() + (part.image ? 90000 : 9000)
    let retried = false
    let ok = false
    do {
      await sleep(450)
      check()
      const got = await state(body, md)
      if (
        inline &&
        part.image &&
        got.srcs.length === images &&
        got.srcs.some(
          (src, index) => src.startsWith('data:') && src !== inline[index] && inline.includes(src),
        )
      )
        throw Error('B 站图片顺序发生变化，已暂停，请检查第 ' + images + ' 张图的位置。')
      if (confirmed(got, expected, inline)) {
        if (part.image) verifyImages(got, article, t)
        ok = true
        break
      }
      if (part.image && !retried) retried = await retryImage(body, t)
    } while (Date.now() < until)
    if (!ok)
      throw Error(
        part.image
          ? '第 ' + images + ' 张图未确认上传。已暂停，请核对图片和后续段落。'
          : '编辑器返回的正文与原文有差异，已暂停，请检查第 ' + (images + 1) + ' 段图文。',
      )
  }
  check()
  await sleep(500)
  const final = await state(body, md)
  verifyImages(final, article, t)
  if (slim(await value(title)) !== slim(draft.title) || !confirmed(final, expected, inline))
    throw Error('编辑器内容已变化，请人工检查。')
  if (final.srcs.some((src) => src.startsWith('data:')))
    draft.note += '图片已嵌入编辑页，请手动保存草稿后检查平台是否保留图片。'
  if (final.warnings.length) draft.note += final.warnings.join('；') + '。'
  return { state: 'review', detail: draft.note + '已核对标题、正文和图片位置，请在编辑页审核排版。' }
}
module.exports = {
  enter,
  navigate,
  fill,
  trusted,
  getFields,
  isArticle,
  state,
  plan,
  segment,
  slim,
  confirmed,
  knownFooter,
  verifyImages,
  paste,
  focusZhihuEnd,
}
