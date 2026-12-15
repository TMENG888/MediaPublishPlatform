const { normalize } = require('./source-url')
const { build } = require('./render')

// Runs in the document. Only read visible document blocks, never the toolbar or comments.
async function scan(progress) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const root = document.querySelector('.docx-page-block')
  let pane = root
  while (pane && !/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement
  pane = pane || document.scrollingElement
  pane.scrollTop = 0
  await wait(600)
  const clean = (s) => s.replace(/[\u200b\u202c\u2061-\u2064\ufeff]/g, '')
  const title = clean(
    root.querySelector('.ace-line')?.textContent || document.title.replace(/\s*[-|] (飞书|Lark).*/, ''),
  ).trim()
  const blocks = new Map(),
    warnings = new Set()
  const esc = (s) =>
    s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
  function inline(node) {
    if (node.nodeType === 3) return esc(clean(node.textContent))
    if (node.nodeType !== 1 || ['BUTTON', 'SCRIPT', 'STYLE', 'SVG'].includes(node.tagName)) return ''
    if (node.tagName === 'BR') return '<br>'
    let text = [...node.childNodes].map(inline).join('')
    if (!text) return ''
    const style = node.style
    if (
      ['B', 'STRONG'].includes(node.tagName) ||
      style.fontWeight === 'bold' ||
      Number(style.fontWeight) >= 600
    )
      text = '<strong>' + text + '</strong>'
    if (['I', 'EM'].includes(node.tagName) || style.fontStyle === 'italic')
      text = '<em>' + text + '</em>'
    if (style.textDecoration.includes('line-through')) text = '<del>' + text + '</del>'
    if (style.textDecoration.includes('underline')) text = '<u>' + text + '</u>'
    if (node.matches('code,.inline-code,.code-inline')) text = '<code>' + text + '</code>'
    if (style.color || style.backgroundColor)
      text =
        '<span style="color:' +
        style.color +
        ';background-color:' +
        style.backgroundColor +
        '">' +
        text +
        '</span>'
    if (node.tagName === 'A' && /^https?:/.test(node.href))
      text = '<a href="' + esc(node.href) + '">' + text + '</a>'
    return text
  }
  async function picture(x) {
    const img = [...x.querySelectorAll('.image-block img, img')]
      .filter((i) => i.complete)
      .sort((a, b) => b.naturalWidth - a.naturalWidth)[0]
    if (!img || !img.naturalWidth || !img.complete) return
    try {
      const c = document.createElement('canvas')
      const scale = Math.min(1, 2800 / Math.max(img.naturalWidth, img.naturalHeight))
      c.width = Math.round(img.naturalWidth * scale)
      c.height = Math.round(img.naturalHeight * scale)
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
      let data = c.toDataURL('image/png')
      if (data.length > 4200000) data = c.toDataURL('image/jpeg', 0.95)
      const align = x.querySelector('.align-left')
        ? 'left'
        : x.querySelector('.align-right')
          ? 'right'
          : 'center'
      return {
        data,
        width: Math.round(img.getBoundingClientRect().width) || c.width,
        align,
        natural: c.width,
      }
    } catch {
      return null
    }
  }
  // Feishu can mount a distant image before rendering the paragraphs above it.
  // Merge overlapping DOM sequences, independent of block ID or first-seen order.
  const order = []
  let last = [],
    ended = 0,
    bytes = 0
  for (let step = 0; step < 1500; step++) {
    const nodes = [...root.querySelectorAll('.block[data-block-id]')].filter(
      (x) => !x.closest('.bear-virtual-pre-renderer,.docx-back_ref_list-block,.docx-table-block .block'),
    )
    const current = nodes.map((x) => x.dataset.blockId)
    if (last.length && current.length && !last.some((id) => current.includes(id)))
      warnings.add('滚动时检测到内容断层，请重新读取。')
    if (current.length) last = current
    for (let i = 0; i < current.length; i++) {
      const id = current[i]
      if (order.includes(id)) continue
      const next = current.slice(i + 1).find((key) => order.includes(key))
      const pos = i ? order.indexOf(current[i - 1]) + 1 : next ? order.indexOf(next) : order.length
      order.splice(pos, 0, id)
    }
    for (const x of nodes) {
      const key = x.dataset.blockId,
        type = x.className.match(/docx-([\w-]+)-block/)?.[1]
      if (!type || ['page', 'grid', 'grid_column', 'quote_container', 'callout'].includes(type)) continue
      const prev = blocks.get(key)
      if (prev && !prev.pending && type !== 'code' && type !== 'table') continue
      if (type === 'image') {
        let img = await picture(x)
        const r = x.getBoundingClientRect()
        if (r.bottom > 0 && r.top < innerHeight) {
          for (let n = 0; n < 30 && (!img || (n < 13 && img.natural <= 360 && img.width > 360)); n++) {
            await wait(160)
            img = (await picture(x)) || img
          }
        } else if (!img || (img.natural <= 360 && img.width > 360)) {
          blocks.set(key, { type, pending: true })
          continue
        }
        if (img) {
          bytes += img.data.length
          if (bytes > 110000000) throw Error('图片总量过大，请拆分文档后重试。')
          blocks.set(key, { type, ...img })
        } else blocks.set(key, { type, pending: true })
        continue
      }
      if (
        type === 'code' &&
        x.getBoundingClientRect().top < innerHeight &&
        x.getBoundingClientRect().bottom > 0
      )
        await wait(350)
      const lines = [...x.querySelectorAll('.ace-line')].filter(
        (l) => l.closest('.block[data-block-id]') === x,
      )
      let html = lines.map(inline).join('<br>')
      if (type === 'code')
        html = esc(
          lines
            .filter((l, i) => i > 0 || clean(l.textContent).trim() !== '代码块')
            .map((l) => clean(l.textContent))
            .join('\n'),
        )
      if (type === 'table') {
        html = [...x.querySelectorAll('tr')]
          .map(
            (row) =>
              '<tr>' +
              [...row.querySelectorAll('td,th')]
                .map(
                  (cell) =>
                    '<td>' + [...cell.querySelectorAll('.ace-line')].map(inline).join('<br>') + '</td>',
                )
                .join('') +
              '</tr>',
          )
          .join('')
      }
      if (prev && prev.html.length >= html.length) continue
      if (
        (!lines.length && !['divider', 'table'].includes(type)) ||
        (!html && ['code', 'table'].includes(type))
      )
        warnings.add('存在无法完整读取的区块（' + type + '），请展开或转换后重试。')
      const align = lines[0] ? getComputedStyle(lines[0]).textAlign : 'left'
      blocks.set(key, { type, html, align, num: parseInt(x.querySelector('.order')?.textContent) || 1 })
    }
    if (step % 3 === 0 && window.draftProgress) await window.draftProgress(progress, blocks.size)
    if (pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 3) {
      if (++ended >= 3) break
      await wait(370)
    } else {
      ended = 0
      pane.scrollTop += Math.max(180, Math.floor(pane.clientHeight * 0.73))
      await wait(250)
    }
  }
  pane.scrollTop = 0
  const items = order.map((key) => blocks.get(key)).filter(Boolean)
  if (ended < 3) warnings.add('未能到达文档末尾，请拆分后重试。')
  if (items.some((x) => x.pending)) warnings.add('部分图片未加载，请检查网络后重新读取。')
  return { title, items, warnings: [...warnings] }
}
async function read(page, url, id) {
  const target = normalize(url)
  await page.bringToFront()
  await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 45000 })
  await page
    .waitForFunction(
      () =>
        document.querySelector('.docx-page-block .ace-line') ||
        /^(accounts|passport)\./.test(location.hostname) ||
        /扫码登录|无访问权限|申请访问权限/.test(document.body.innerText),
      null,
      { timeout: 18000 },
    )
    .catch(() => {})
  if (!(await page.locator('.docx-page-block .ace-line').count())) {
    throw Error('请在飞书窗口登录并确认有阅读权限，打开文档后重试。')
  }
  if (normalize(page.url()) !== target && !target.includes('/wiki/'))
    throw Error('飞书打开了不同的文档，请核对链接。')
  await page.waitForTimeout(1100)
  const data = await page.evaluate(scan, id)
  if (!data.title || !data.items.length) throw Error('未读到标题或正文，请确认文档已经加载。')
  return build(data)
}
module.exports = { read, scan }
