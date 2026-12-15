const { setTimeout: wait } = require('node:timers/promises')
const { platformTags } = require('../public/rules')
const { state, paste, slim, segment, plan, confirmed, verifyImages, focusZhihuEnd } = require('./editor')

async function exact(list, topic) {
  const index = await list.evaluateAll(
    (items, tag) =>
      items.findIndex(
        (e) =>
          e.getClientRects().length &&
          e.innerText
            ?.trim()
            .replace(/[\u200b-\u200f\ufeff]/g, '')
            .replace(/^#/, '')
            .trim()
            .toLowerCase() === tag.toLowerCase(),
      ),
    topic,
  )
  return index < 0 ? null : list.nth(index)
}
async function search(box, list, tag) {
  await box.fill(tag, { timeout: 2000 })
  await wait(530)
  for (let i = 0; i < 5; i++) {
    const found = await exact(list, tag)
    if (found) return found
    await wait(240)
  }
}
const lines = async (el) =>
  (await el.innerText({ timeout: 1400 }))
    .split('\n')
    .map((s) =>
      s
        .replace(/[\u200b-\u200f\ufeff]/g, '')
        .trim()
        .replace(/^#/, ''),
    )
    .filter(Boolean)

async function zhihu(frame, wanted, found, check) {
  const box = frame.locator('input[aria-label="搜索话题"]').first()
  const add = frame.getByRole('button', { name: '添加话题', exact: true }).first()
  const pane = box.locator('xpath=../../../..')
  const selected = async () => {
    if (!(await pane.count())) return
    const current = await pane.evaluate(
      (el) => {
        const copy = el.cloneNode(true)
        copy
          .querySelectorAll('.Popover-content,[role=listbox],button,label')
          .forEach((node) => node.remove())
        return [...copy.querySelectorAll('*')]
          .filter((e) => !e.children.length)
          .map((e) => e.textContent.trim().replace(/^#/, '').toLowerCase())
      },
      undefined,
      { timeout: 1200 },
    )
    for (const tag of wanted) if (current.includes(tag.toLowerCase())) found.add(tag)
  }
  const candidates = frame.locator(
    '.Popover-content:visible button:visible:enabled:not([aria-disabled=true]), [role=listbox]:visible [role=option]:visible:not([aria-disabled=true]):not([disabled])',
  )
  await selected()
  for (const tag of wanted) {
    check()
    if (found.has(tag)) continue
    try {
      if (!(await box.isVisible()) && (await add.isVisible())) {
        await add.click({ timeout: 1600 })
        await box.waitFor({ state: 'visible', timeout: 1500 })
      }
      if (!(await box.isVisible()) || !(await box.isEditable())) break
      // Keep the exact text constraint even if suggestions reorder before the click.
      const escaped = tag.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')
      const match = candidates
        .filter({ hasText: new RegExp('^\\s*#?\\s*' + escaped + '\\s*$', 'i') })
        .first()
      await box.fill(tag, { timeout: 1600 })
      await match.waitFor({ state: 'visible', timeout: 2000 })
      check()
      if ((await box.inputValue({ timeout: 800 })) !== tag) continue
      await match.click({ timeout: 1500 })
      await wait(300)
      await selected()
    } catch {
      // A missing, disabled or expired suggestion must not block later topics.
      check()
    } finally {
      if (await box.isVisible()) await box.fill('', { timeout: 800 }).catch(() => {})
    }
  }
  // Closing the picker after a miss can also hide the search box for subsequent tags.
  if ((await box.isVisible()) && (await box.evaluate((el) => el === document.activeElement)))
    await box.press('Escape', { timeout: 800 }).catch(() => {})
  await selected()
}
async function bili(frame, wanted, found, check) {
  const current = await frame.locator('.form-item .topic-tag-text:visible').allInnerTexts()
  if (current.length) {
    for (const tag of wanted) if (current.some((value) => value.trim() === tag)) found.add(tag)
    return
  }
  const trigger = frame.locator('button.topic-button').first()
  const panel = frame.locator('.topic-dialog:visible').first()
  if (!(await trigger.isVisible())) return
  const existing = await lines(trigger.locator('xpath=../..'))
  for (const tag of wanted) if (existing.includes(tag)) found.add(tag)
  if (found.size) return
  if ((await trigger.innerText()).trim() !== '添加话题') return
  await trigger.click()
  try {
    const box = panel.locator('[placeholder="搜索话题"]')
    for (const tag of wanted) {
      check()
      const result = await search(box, panel.locator('.topic-item-name'), tag)
      if (!result) continue
      check()
      await result.click()
      check()
      await panel.locator('.topic-action').getByText('确认', { exact: true }).click()
      await wait(450)
      const text = await frame
        .locator('.form-item')
        .filter({ has: frame.getByText('话题', { exact: true }) })
        .first()
        .innerText({ timeout: 1200 })
      if (text.includes(tag)) found.add(tag)
      break
    }
  } finally {
    if (await panel.isVisible())
      await panel
        .locator('.topic-action')
        .getByText('取消', { exact: true })
        .click()
        .catch(() => {})
  }
}
async function douyin(frame, wanted, found, check) {
  const area = frame.locator('[class*="topicContent-"]').first()
  if (!(await area.isVisible())) return
  const existing = await lines(area)
  for (const tag of wanted) if (existing.includes(tag)) found.add(tag)
  if (
    found.size === wanted.length ||
    existing.filter((tag) => tag && !tag.includes('添加话题')).length >= 5
  )
    return
  const modal = frame.locator('.semi-modal:visible').filter({ hasText: '添加话题' }).first()
  const open = area.getByText('点击添加话题', { exact: true })
  if (!(await modal.isVisible())) {
    if (await open.isVisible()) await open.click()
    else {
      const add = area.locator('[class*="addTopic"],[class*="addIcon"]').first()
      if (!(await add.isVisible())) return
      await add.click()
    }
  }
  const selected = []
  try {
    const box = modal.locator('input[placeholder*="想添加的话题"]')
    for (const tag of wanted) {
      check()
      if (selected.length + found.size >= 5) break
      if (found.has(tag)) continue
      const result = await search(
        box,
        modal.locator('[class*="dropdownItem"] [class*="topicName-"]'),
        tag,
      )
      if (!result) continue
      check()
      await result.click()
      await wait(250)
      selected.push(tag)
    }
    if (selected.length) {
      const confirm = modal.locator('button').filter({ hasText: '确认添加' }).first()
      check()
      if (await confirm.isEnabled()) await confirm.click({ timeout: 2200 })
      await wait(450)
      const final = await lines(area)
      for (const tag of selected) if (final.includes(tag)) found.add(tag)
    }
  } finally {
    if (await modal.isVisible())
      await modal
        .locator('[class*=closeIcon]')
        .first()
        .click({ timeout: 1500 })
        .catch(() => {})
  }
}
async function inlineFooter(body, footer) {
  if (!footer) return false
  return body.evaluate((el, footer) => {
    if (!el.isContentEditable) return false
    const last = Array.from(el.querySelectorAll('p,.public-DraftStyleDefault-block'))
      .filter((e) => e.textContent.trim())
      .at(-1)
    const text = last?.textContent.trimEnd().replaceAll('\u00a0', ' ') || ''
    return text.endsWith(footer) && text.length > footer.length
  }, footer)
}
async function replaceTail(body, old, next, split, check, platform) {
  if (await body.evaluate((el) => el.tagName === 'TEXTAREA')) {
    await body.evaluate((el, old) => {
      const value = el.value.trimEnd()
      if (!value.endsWith(old)) throw Error('文末话题已修改，请手动检查。')
      el.focus()
      el.setSelectionRange(value.length - old.length, value.length)
    }, old)
    if (next) await body.page().keyboard.insertText(next)
    else await body.page().keyboard.press('Backspace')
    return
  }
  const name = await body.evaluate((el) =>
    el.CodeMirror ? 'cm' : el.matches('.public-DraftEditor-content') ? 'draft' : 'html',
  )
  if (name === 'cm') {
    await body.evaluate(
      (el, { old, next }) => {
        const cm = el.CodeMirror,
          value = cm.getValue().trimEnd()
        if (!value.endsWith(old)) throw Error('文末话题已修改，请手动检查。')
        cm.replaceRange(next, cm.posFromIndex(value.length - old.length), cm.posFromIndex(value.length))
      },
      { old, next },
    )
    return
  }
  if (name === 'draft') await focusZhihuEnd(body)
  else {
    await body.focus()
    await body.press('Control+End')
  }
  const matched = await body.evaluate((el, old) => {
    const sel = getSelection()
    if (!el.contains(sel.focusNode) || !sel.isCollapsed) return false
    for (let i = 0; i < old.length + 32; i++) {
      sel.modify('extend', 'backward', 'character')
      if (!el.contains(sel.focusNode)) break
      if (sel.toString().replaceAll('\u202f', '').replaceAll('\u00a0', ' ').trim() === old) return true
    }
    sel.collapseToEnd()
    return false
  }, old)
  if (!matched) throw Error('文末话题已变化，请手动检查。')
  check()
  await wait(180)
  if (
    !(await body.evaluate(
      (el, text) =>
        el.contains(getSelection().anchorNode) &&
        el.contains(getSelection().focusNode) &&
        getSelection().toString().replaceAll('\u202f', '').replaceAll('\u00a0', ' ').trim() === text,
      old,
    ))
  )
    throw Error('文末选区已变化，已暂停。')
  check()
  if (split && next) {
    await body.page().keyboard.press('Enter')
    await wait(180)
    if (
      !(await body.evaluate(
        (el) => el.contains(getSelection().anchorNode) && getSelection().isCollapsed,
      ))
    )
      throw Error('光标已移出正文，请检查文末。')
    check()
  }
  if (!next) await body.page().keyboard.press('Backspace')
  else if (platform === 'wechat') {
    // ProseMirror recognizes pasted hashtags as topics. Typing the replacement inherits text styling.
    await body.evaluate((el, text) => {
      const data = new DataTransfer()
      const p = document.createElement('p')
      p.textContent = text
      data.setData('text/plain', text)
      data.setData('text/html', p.outerHTML)
      if (
        el.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        )
      )
        document.execCommand('insertText', false, text)
    }, next)
  } else await body.page().keyboard.insertText(next)
}
async function applyTopics(fields, t, article, input, check) {
  const tags = platformTags(t.id, input)
  const { body, frame, title } = fields
  const previous = t.managed.footer || ''
  if (!tags.length && !previous) return ''
  const found = new Set()
  const native = { zhihu, bilibili: bili, douyin }[t.id]
  if (tags.length && native) {
    try {
      await native(frame, tags, found, check)
    } catch {
      check()
    }
  }
  check()
  const nativeOnly = t.id === 'douyin' || t.id === 'zhihu'
  const note =
    nativeOnly && tags.length
      ? '原生话题匹配 ' + found.size + ' 个，跳过 ' + (tags.length - found.size) + ' 个。'
      : ''
  if (nativeOnly && !previous) return note
  const paired =
    t.id === 'bilibili' &&
    (await frame.locator('.new-tip__text').filter({ hasText: '#文案#' }).count()) > 0
  const footer = nativeOnly
    ? ''
    : tags
        .filter((tag) => paired || !found.has(tag))
        .map((tag) => '#' + tag + (paired ? '#' : ''))
        .join(' ')
  const md = !!t.markdown
  const draft = plan(t, article, await title.evaluate((el) => el.maxLength))
  const expected = draft.parts.map((part) => segment(part, md)).join('')
  const inline = t.id === 'bilibili' ? article.parts.filter((x) => x.image).map((x) => x.image) : null
  const before = await state(body, md)
  const matches = (got, text) =>
    confirmed(got, expected + slim(text), inline) &&
    (!text || got.ordered.trimEnd().replaceAll('\u00a0', ' ').endsWith(text))
  const split = !md && (await inlineFooter(body, previous))
  const plainWechat =
    t.id === 'wechat' &&
    previous &&
    previous === footer &&
    (await body.evaluate(
      (el) => el.matches('.rich_media_content .ProseMirror') && !el.querySelector('a.wx_topic_link'),
    ))
  if (!matches(before, footer) || split || plainWechat) {
    t.managed.pendingFooter = footer
    if (previous && matches(before, previous))
      await replaceTail(body, previous, footer, split, check, t.id)
    else if (footer && confirmed(before, expected, inline)) {
      const safe = footer.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      await paste(
        body,
        { text: '\n\n' + footer, md: footer, html: '<p><br></p><p>' + safe + '</p>' },
        md,
        t,
        0,
      )
    } else throw Error('正文有改动，未追加话题，请检查。')
    await wait(740)
  }
  const after = await state(body, md)
  verifyImages(after, article, t)
  if (!matches(after, footer)) throw Error('文末标签未通过核对，请检查编辑页。')
  t.managed.footer = footer
  delete t.managed.pendingFooter
  if (nativeOnly) return note
  if (t.id === 'wechat' && footer) {
    const links = await body
      .locator('p:has(a.wx_topic_link)')
      .last()
      .locator('a.wx_topic_link')
      .allInnerTexts()
    const count = tags.filter((tag) => links.includes('#' + tag)).length
    if (count)
      return (
        '公众号话题链接 ' +
        count +
        ' 个。' +
        (tags.length > count ? '文末文本标签 ' + (tags.length - count) + ' 个。' : '')
      )
  }
  if (paired) {
    const linked = await body
      .locator('p:last-child a[data-type=topic]')
      .evaluateAll((es) => es.map((e) => e.dataset.label))
    const nativeCount = tags.filter((tag) => found.has(tag) || linked.includes(tag)).length
    return (
      '原生话题及专栏标签 ' +
      nativeCount +
      ' 个。' +
      (tags.length > nativeCount ? '文末文本标签 ' + (tags.length - nativeCount) + ' 个。' : '')
    )
  }
  const suffix = footer ? '文末文本标签 ' + (tags.length - found.size) + ' 个。' : ''
  return (found.size ? '原生话题 ' + found.size + ' 个。' : '') + suffix
}
module.exports = { applyTopics }
