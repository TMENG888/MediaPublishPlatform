const { getFields, isArticle, trusted } = require('./routes')
const { state, slim, plan, segment, confirmed, verifyImages } = require('./editor')

async function pickPage(platform, article, pinned, candidates, sameDocument) {
  const open = [...new Set([pinned, ...candidates])].filter((p) => p && !p.isClosed())
  let best = null
  function consider(page, rank, resume = false) {
    if (!best || rank > best.rank) best = { page, rank, resume }
  }
  // A closed login tab or a portal that opened its own tab can break a cached reference.
  // Inspect editor contents before using a destination, never just its hostname.
  for (const page of open) {
    if (!trusted(page, platform)) {
      if (
        page === pinned &&
        /\/(login|signin|passport|captcha)(\/|$)/.test(new URL(page.url()).pathname)
      )
        consider(page, 1)
      continue
    }
    try {
      const fields = await getFields(page, platform)
      if (!fields || !(await isArticle(page, platform))) {
        if (page === pinned) consider(page, 2)
        continue
      }
      const info = await fields.title.evaluate((el) => ({
        title: el.value ?? el.innerText,
        limit: el.maxLength,
      }))
      const md = !!platform.markdown
      const draft = plan(platform, article, info.limit)
      const title = slim(info.title)
      const blank = !title || (platform.id === 'csdn' && title === '【无标题】')
      const matchingTitle = draft.accepted.some((text) => title === slim(text))
      if (!blank && !matchingTitle) {
        if (page === pinned && sameDocument) consider(page, 3)
        continue
      }
      const got = await state(fields.body, md)
      const text = slim(got.ordered)
      if (blank && !text && !got.srcs.length) {
        consider(page, 4)
        continue
      }
      if (!blank && matchingTitle) {
        const segments = draft.parts.map((part) => segment(part, md))
        const expected = segments.join('')
        const inline =
          platform.id === 'bilibili'
            ? article.parts.filter((part) => part.image).map((part) => part.image)
            : null
        // Do not make a second draft if the current draft is still rendering,
        // has an upload error, or contains manual changes.
        consider(page, 5, true)
        if (
          confirmed(got, expected, inline) ||
          (platform.managed?.footer && confirmed(got, expected + slim(platform.managed.footer), inline))
        ) {
          verifyImages(got, article, platform)
          return { page, resume: true, complete: true }
        }
        if (text && expected.startsWith(text)) {
          consider(page, 6 + text.length / Math.max(1, expected.length), true)
        }
      } else if (page === pinned && sameDocument) consider(page, 3)
    } catch {
      if (page === pinned && sameDocument) consider(page, 2)
    }
  }
  return best
}

function repeatJob(job, current, url, ids, preview, pages) {
  if (
    !job ||
    job.error ||
    !current ||
    current.url !== url ||
    url !== job.url ||
    preview !== current.id ||
    !job.targets.length
  )
    return false
  const next = ids.filter((id) => !job.targets.some((t) => t.id === id))
  job.targets.push(...next.map((id) => ({ id, state: 'queued', detail: '等待处理' })))
  return ids.filter((id) => {
    const done = job.targets.find((t) => t.id === id).state === 'review'
    return !done || !pages.get(id) || pages.get(id).isClosed()
  })
}
module.exports = { pickPage, repeatJob }
