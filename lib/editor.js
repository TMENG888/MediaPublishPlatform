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
      copy
        .querySelectorAll(
          '.editor_content_placeholder,.ProseMirror-widget,.ProseMirror-trailingBreak,.ProseMirror-separator,.eva3-image-caption.is-placeholder,.eva3-code-block-line-number,.node-image button',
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
    return { srcs, ordered, warnings }
  }, md)
}
async function paste(body, part, md) {
  if (await body.evaluate((el) => el.isContentEditable)) {
    await body.focus()
    await body.press('Control+End')
    await sleep(110)
  }
  await body.evaluate(
    (body, { part, md }) => {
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

function plan(t, article, max) {
  let title = article.title,
    parts = article.parts,
    note = ''
  const limit = max > 0 ? max : t.id === 'douyin' ? 30 : 0
  if (limit && title.length > limit) {
    const clause = title.split(/[：:，,。！!？?｜|]/)[0]
    title =
      clause.length >= 5 && clause.length <= limit
        ? clause
        : Array.from(title.slice(0, limit - 1))
            .join('')
            .replace(/[\uD800-\uDBFF]$/, '') + '…'
    const txt = article.title
    const escaped = txt.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    parts = [{ html: '<h2>' + escaped + '</h2>', text: txt, md: '## ' + txt }, ...parts]
    note = '平台标题限 ' + limit + ' 字，已用短标题，完整原题保留在正文首行。'
  }
  return { title, parts, note }
}
const segment = (part, md) => (part.image ? '\uFFFC' : slim(md ? part.md : part.text))
const confirmed = (got, expected, inline) =>
  slim(got.ordered) === expected &&
  got.srcs.length === expected.split('\uFFFC').length - 1 &&
  got.srcs.every((src, i) => /^https?:\/\//.test(src) || (src && inline?.[i] === src))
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
  const before = await state(body, md)
  const raw = await value(title)
  const blank = !slim(raw) || (t.id === 'csdn' && raw === '【无标题】')
  let images = 0,
    start = 0,
    expected = ''
  const segments = draft.parts.map((part) => segment(part, md))
  if (!blank || slim(before.ordered) || before.srcs.length) {
    if (!resume || slim(raw) !== slim(draft.title))
      throw Error('检测到已有内容，未覆盖。请先打开一篇空白文章。')
    while (start < segments.length && expected.length < slim(before.ordered).length) {
      expected += segments[start]
      if (draft.parts[start++].image) images++
    }
    if (!confirmed(before, expected, inline))
      throw Error('已填写部分和原文不一致，未继续追加，请检查当前编辑页。')
  }
  if (blank) {
    check()
    if (display && (await display.isVisible())) await display.click()
    await title.fill(draft.title)
    if (t.id === 'csdn') await title.blur()
    await sleep(420)
    if (slim(await value(title)) !== slim(draft.title)) throw Error('标题被平台截断，请在编辑页检查。')
  }
  for (let i = start; i < draft.parts.length; i++) {
    check()
    const part = draft.parts[i]
    show('正在填写正文，已核对 ' + images + ' / ' + article.images + ' 张图片')
    if (part.image) images++
    expected += segments[i]
    await paste(body, part, md)
    const until = Date.now() + (part.image ? 30000 : 5500)
    let ok = false
    do {
      await sleep(450)
      check()
      const got = await state(body, md)
      if (confirmed(got, expected, inline)) {
        ok = true
        break
      }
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
  if (slim(await value(title)) !== slim(draft.title) || !confirmed(final, expected, inline))
    throw Error('编辑器内容已变化，请人工检查。')
  if (final.srcs.some((src) => src.startsWith('data:')))
    draft.note += '图片已嵌入编辑页，请手动保存草稿后检查平台是否保留图片。'
  if (final.warnings.length) draft.note += final.warnings.join('；') + '。'
  return { state: 'review', detail: draft.note + '已核对标题、正文和图片位置，请在编辑页审核排版。' }
}
module.exports = { enter, navigate, fill, trusted, getFields, isArticle, state, plan, segment, slim }
