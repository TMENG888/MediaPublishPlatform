const { setTimeout: sleep } = require('node:timers/promises')
const { state, segment, slim, confirmed, plan } = require('./editor')
const { applyCovers } = require('./covers')

const csModal = '.modal__publish-article:visible'
const tagChips = '.mark_selection_title_el_tag .el-tag'
const csPreview = '.preview-box > img.preview'
const jjPanel = '.publish-popup > .panel:visible'
const names = async (list) => (await list.allInnerTexts()).map((s) => s.trim()).filter(Boolean)
const has = (list, value) => list.some((t) => t.toLowerCase() === value.toLowerCase())
const csId = (p) => new URL(p.url()).searchParams.get('articleId')
async function waitForValue(read, check, timeout = 5000) {
  const limit = Date.now() + timeout
  do {
    check()
    const result = await read()
    if (result) return result
    await sleep(200)
  } while (Date.now() < limit)
  return false
}
async function exactOption(list, name, check) {
  const option = list.filter({
    hasText: new RegExp('^\\s*' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'i'),
  })
  const match = await waitForValue(
    async () => (await option.count()) === 1 && (await option.isVisible()),
    check,
    1550,
  )
  if (!match) return false
  check()
  await option.click({ timeout: 2200 })
  return true
}

async function openSettings(fields, t, check) {
  const { frame, p } = fields
  const cs = t.id === 'csdn'
  const u = new URL(p.url())
  if (
    cs
      ? u.hostname !== 'editor.csdn.net' || !/^\/md\/?$/.test(u.pathname)
      : u.hostname !== 'juejin.cn' || !/^\/editor\/drafts\/(?:new|\d+)\/?$/.test(u.pathname)
  )
    throw Error('未识别到新建草稿编辑页，已暂停。')
  const panel = frame.locator(cs ? csModal : jjPanel)
  if (!(await panel.count())) {
    // The toolbar trigger and final submit button share text on CSDN. Never search by page-wide text.
    const opener = cs
      ? frame
          .locator('.operate-box:has(.btn-save) > button.btn-publish:visible')
          .filter({ hasText: /^\s*发布文章\s*$/ })
      : frame
          .locator(
            '.editor-header .publish-popup:has(> .panel .category-list) > button.xitu-btn:visible',
          )
          .filter({ hasText: /^\s*发布\s*$/ })
    if (
      (await opener.count()) !== 1 ||
      !(await opener.evaluate(
        (el) =>
          !el.closest(
            'form,.modal,[role=dialog],.publish-popup .panel,.publish-article-modal__footer',
          ) && el.getAttribute('type') !== 'submit',
      ))
    )
      throw Error('未找到独立的文章设置入口，已停止。')
    check()
    await opener.click({ timeout: 3000 })
  }
  await panel.waitFor({ state: 'visible', timeout: 5500 })
  const marker = panel
    .locator(cs ? '.publish-article-modal__footer button' : '.category-list .item')
    .filter(cs ? { hasText: /^\s*保存为草稿\s*$/ } : {})
  if (!(await marker.count())) throw Error('未识别到文章设置面板，已暂停。')
  await sleep(450)
  check()
  return panel
}

async function csdnTags(panel, tags, check) {
  const chips = panel.locator(tagChips)
  const initial = await names(chips)
  const picker = panel.locator('.form-tag-box .mark_selection_box:visible')
  for (const tag of tags) {
    check()
    const current = await names(chips)
    if (has(current, tag)) continue
    if (!(await picker.count())) {
      const add = panel
        .locator('.form-tag-box button.tag__btn-tag:visible')
        .filter({ hasText: /添加文章标签/ })
      if ((await add.count()) !== 1 || !(await add.isEnabled())) break
      await add.click({ timeout: 2200 })
    }
    const hint = await picker.locator('.mark_selection_hint').allInnerTexts()
    if (hint.some((s) => /还可添加\s*0\s*个/.test(s))) break
    const box = picker.locator('.mark_selection_box_header .el-autocomplete input:visible')
    if (!(await box.count())) break
    await box.fill(tag, { timeout: 2000 })
    const items = panel.locator('.el-autocomplete-suggestion:visible li[role=option]:visible')
    if (await exactOption(items, tag, check)) {
      await waitForValue(async () => has(await names(chips), tag), check, 1900)
    }
  }
  if (await picker.count()) {
    const close = picker.locator('button.modal__close-button[title="关闭"]:visible')
    check()
    if ((await close.count()) === 1) await close.click({ timeout: 2000 })
    else
      await panel
        .locator('.form-tag-box .modal__close-button[title="关闭"]:visible')
        .click({ timeout: 2000 })
  }
  const selected = await names(chips)
  if (!initial.every((tag) => has(selected, tag))) throw Error('原有文章标签发生变化，已暂停保存。')
  return selected
}

async function verifyDraft(fields, t, article, check) {
  check()
  const draft = plan(t, article, await fields.title.evaluate((el) => el.maxLength))
  const title = await fields.title.evaluate((el) => el.value ?? el.innerText)
  const expected = draft.parts.map((part) => segment(part, true)).join('') + slim(t.managed.footer || '')
  const got = await state(fields.body, true)
  if (slim(title) !== slim(draft.title) || !confirmed(got, expected, null))
    throw Error('保存前发现标题、正文或图片位置变化，已暂停。')
}

async function saveCsdn(fields, panel, t, article, tags, cover, check) {
  const { p, frame } = fields
  const beforeId = csId(p)
  const coverOk = async () =>
    !cover ||
    (await panel
      .locator(csPreview)
      .evaluateAll((es) =>
        es.some((e) => e.naturalWidth && /^https?:/.test(e.src) && e.getAttribute('src')),
      ))
  if (!(await coverOk())) throw Error('未核实文章封面，已暂停保存。')
  await verifyDraft(fields, t, article, check)
  const status = frame.locator('.operate-box .save-message')
  const savedText = async () => (await status.allInnerTexts()).join('').trim()
  const previous = await savedText()
  const save = panel
    .locator('.publish-article-modal__footer > button:visible')
    .filter({ hasText: /^\s*保存为草稿\s*$/ })
  if ((await save.count()) !== 1 || !(await save.isEnabled()))
    throw Error('未找到唯一可用的保存草稿按钮。')
  check()
  // Saving an unchanged CSDN draft need not advance its visible timestamp.
  // Observe the editor's own save action. Never issue publication requests.
  let acknowledged = false,
    failed = false
  const response = async (r) => {
    const url = new URL(r.url())
    if (
      !url.hostname.endsWith('.csdn.net') ||
      !url.pathname.endsWith('/mdeditor/saveArticle') ||
      r.request().method() !== 'POST' ||
      r.frame() !== frame
    )
      return
    if (!r.ok()) {
      failed = true
      return
    }
    const data = await r.json().catch(() => null)
    const id = data?.data?.articleId ?? data?.data?.id
    if (id && beforeId && String(id) !== beforeId) {
      failed = true
      return
    }
    acknowledged = data?.success === true || Number(data?.code) === 200
    if (data?.success === false) failed = true
  }
  p.on('response', response)
  let ok
  try {
    await save.click({ timeout: 3500 })
    ok = await waitForValue(
      async () => {
        if (failed) throw Error('平台未确认草稿保存成功，请在当前页面检查。')
        const id = csId(p)
        if (beforeId && id && id !== beforeId) throw Error('草稿编号发生变化，已停止。')
        const current = await savedText()
        return (
          id &&
          /^\d+$/.test(id) &&
          (acknowledged || (current !== previous && /文章已保存|保存成功/.test(current)))
        )
      },
      check,
      12500,
    )
  } finally {
    p.off('response', response)
  }
  if (!ok) throw Error('未收到新的草稿保存成功提示，请在当前页面检查。')
  const active = (await panel.count()) ? panel : await openSettings(fields, t, check)
  const savedTags = await names(active.locator(tagChips))
  if (!tags.every((tag) => has(savedTags, tag)) || !(await coverOk()))
    throw Error('保存后标签或封面未通过核对。')
  await verifyDraft(fields, t, article, check)
}

function categoryFor(article, tags) {
  const content = [article.title, ...tags].join(' ')
  const choices = [
    ['人工智能', /人工智能|大模型|智能体|\bAI\b|\bAgent\b|LLM|机器学习/i],
    ['前端', /前端|Vue|React|CSS|JavaScript/i],
    ['后端', /后端|数据库|Spring|MySQL|Redis/i],
    ['客户端', /Android|iOS|客户端/i],
    ['开发工具', /开发工具|Git\b|IDE\b/i],
  ]
  return choices.find(([, test]) => test.test(content))?.[0] || ''
}
function excerpt(article) {
  const start =
    article.parts
      .find((p) => p.text?.trim())
      ?.text?.trim()
      .replace(/\s+/g, ' ') || article.title
  const end = start.slice(0, 100).search(/[。！？!?](?=[^。！？!?]*$)/)
  if (start.length <= 100) return start
  if (end >= 18) return start.slice(0, end + 1)
  return start.slice(0, 99).replace(/[\uD800-\uDBFF]$/, '') + '…'
}

async function juejinSettings(panel, article, prefs, check) {
  const field = panel.locator('.form-item').filter({ hasText: '添加标签' }).first()
  const chips = field.locator('.byte-select__tag')
  const active = panel.locator('.category-list .item.active')
  const category = prefs.category || categoryFor(article, prefs.tags)
  if (category && (!(await active.count()) || (prefs.category && !has(await names(active), category)))) {
    const choice = panel.locator('.category-list').getByText(category, { exact: true })
    check()
    if ((await choice.count()) === 1) await choice.click({ timeout: 2000 })
  }
  const area = panel.locator('textarea').first()
  const summary = (await area.inputValue()).trim()
  const generated =
    summary.length === 100 &&
    article.parts
      .find((p) => p.text?.trim())
      ?.text.trim()
      .replace(/\s+/g, ' ')
      .startsWith(summary)
  if (!summary || generated || (prefs.summary && summary !== prefs.summary)) {
    check()
    await area.fill(prefs.summary || excerpt(article))
    await area.blur()
  }
  const dropdown = panel.page().locator('.byte-select-dropdown.tag-select-add-margin:visible')
  const box = field.locator('input.byte-select__input')
  let full = false
  const original = await names(chips)
  for (const tag of prefs.tags) {
    check()
    if (has(await names(chips), tag)) continue
    if (!(await dropdown.count())) await field.locator('.byte-select__wrap').click({ timeout: 2000 })
    await box.fill(tag, { timeout: 2000 })
    await sleep(400)
    if ((await dropdown.locator('.tag-number').allInnerTexts()).some((s) => s.trim() === '0')) {
      full = true
      break
    }
    const items = dropdown.locator(
      'li.byte-select-option:visible:not(.byte-select-option--disabled):not(.byte-select-option--selected)',
    )
    if (await exactOption(items, tag, check))
      await waitForValue(async () => has(await names(chips), tag), check, 1800)
  }
  if (await dropdown.count()) {
    await box.fill('')
    await panel.locator('.title').first().click({ timeout: 2000 })
  }
  const selected = await names(chips)
  if (!original.every((tag) => has(selected, tag))) throw Error('原有标签发生变化，请核对。')
  const current = await names(active)
  const issues = []
  if (!current.length || (prefs.category && !has(current, prefs.category)))
    issues.push('请在掘金核对分类。')
  if (!selected.length) issues.push('掘金未找到可选的同名标签，请检查。')
  const length = (await area.inputValue()).trim().length
  if (!length || length > 100 || (prefs.summary && (await area.inputValue()) !== prefs.summary))
    issues.push('请核对掘金摘要。')
  return {
    issues,
    selected,
    note:
      (current.length ? '分类「' + current[0] + '」。' : '') +
      '摘要 ' +
      length +
      ' 字。' +
      (full ? '平台标签名额已满。' : ''),
  }
}

async function finishMetadata(fields, t, article, prefs, check, show) {
  if (!['csdn', 'juejin'].includes(t.id)) return applyCovers(fields, t, prefs.covers, check)
  await verifyDraft(fields, t, article, check)
  show('正在核对文章设置…')
  const panel = await openSettings(fields, t, check)
  const cs = t.id === 'csdn'
  const meta = cs
    ? { selected: await csdnTags(panel, prefs.tags, check), issues: [], note: '' }
    : await juejinSettings(panel, article, prefs, check)
  check()
  const img = prefs.covers[t.id]
  let result
  if (
    cs &&
    img &&
    !t.managed.covers?.csdn &&
    !t.managed.pending?.csdn &&
    (await panel
      .locator('.preview-box.hasImg > img.preview')
      .evaluateAll((es) => es.some((e) => e.naturalWidth > 0)))
  ) {
    result = { issues: [], notes: ['保留草稿已有封面。'] }
  } else result = await applyCovers(fields, t, prefs.covers, check)
  result.issues.push(...meta.issues)
  const linked = prefs.tags.filter((tag) => has(meta.selected, tag))
  result.notes.unshift(
    meta.note,
    '原生标签 ' + meta.selected.length + ' 个，匹配 ' + linked.length + ' 个。',
  )
  if (prefs.tags.length && !linked.length && !meta.selected.length)
    result.issues.push('平台没有匹配的原生标签，请核对。')
  if (cs && !result.issues.length) {
    show('正在保存并核对草稿…')
    await saveCsdn(fields, panel, t, article, meta.selected, img, check)
    result.notes.unshift('已保存到草稿箱。')
  } else if (!cs) {
    await verifyDraft(fields, t, article, check)
    const status = fields.frame.locator('.editor-header .status-text:visible')
    await sleep(1300)
    const saved = await waitForValue(
      async () =>
        /保存成功|已保存/.test((await status.allInnerTexts()).join('')) &&
        /\/drafts\/\d+/.test(fields.p.url()),
      check,
      7000,
    )
    if (saved) result.notes.unshift('掘金显示保存成功。')
    else if (
      /自动保存至草稿箱/.test((await status.allInnerTexts()).join('')) &&
      /\/drafts\/\d+/.test(fields.p.url())
    )
      result.notes.unshift('已打开已有草稿，请核对自动保存。')
    else result.issues.push('尚未确认掘金草稿保存成功。')
  }
  return result
}
module.exports = { finishMetadata, openSettings, categoryFor, excerpt }
