const { createHash } = require('node:crypto')
const { presets, topics, platformTags } = require('../public/rules')
const hash = (s) => createHash('sha256').update(s).digest('hex')
function normalizeOptions(input = {}) {
  const subtitle = String(input.subtitle || '')
    .replace(/\s+/g, ' ')
    .trim()
  if (subtitle.length > 180) throw Error('请将副标题缩短至 180 字以内。')
  if (input.tags && !Array.isArray(input.tags)) throw Error('话题格式不正确。')
  const tags = topics((input.tags || []).join('#'))
  if (tags.length > 40 || tags.some((t) => t.length > 70 || /[\u0000-\u001f]/.test(t)))
    throw Error('请使用不超过 40 个话题，每个话题不超过 70 字。')
  const covers = {}
  for (const [id, c] of Object.entries(input.covers || {})) {
    // Older workbenches shared the Douyin feed image with Xiaohongshu.
    if (id === 'xiaohongshu') continue
    if (
      !Object.hasOwn(presets, id) ||
      !Number.isInteger(c?.width) ||
      !Number.isInteger(c.height) ||
      Math.max(c.width, c.height) > 2500 ||
      Math.min(c.width, c.height) < 100 ||
      typeof c.image !== 'string' ||
      c.image.length > 6000000 ||
      !c.image.startsWith('data:image/jpeg;base64,/9j/')
    )
      throw Error('封面格式不正确，请重新选图。')
    const buf = Buffer.from(c.image.split(',')[1], 'base64')
    if (buf.length < 100 || buf.readUInt16BE(buf.length - 2) !== 0xffd9) throw Error('封面图片不完整。')
    covers[id] = { width: c.width, height: c.height, image: c.image }
  }
  const category = String(input.category || '').trim()
  const summary = String(input.summary || '')
    .trim()
    .replace(/\s+/g, ' ')
  if (
    category &&
    !['AI 编程', '后端', '前端', '客户端', '人工智能', '开发工具', '代码人生', '阅读'].includes(category)
  )
    throw Error('掘金分类无效。')
  if (summary.length > 100) throw Error('掘金摘要最多 100 字。')
  return { subtitle, tags, covers, category, summary }
}
function slots(id) {
  if (!Object.hasOwn(presets, id)) return []
  return id === 'douyin' ? ['douyin', 'douyinFeed'] : [id]
}
function optionKey(options, id) {
  const tags = platformTags(id, options.tags)
  const imgs = slots(id).map((slot) => options.covers[slot]?.image || '')
  if (id === 'juejin' && (options.summary || options.category))
    imgs.push(options.summary || '', options.category || '')
  if (!options.subtitle && !tags.length && !imgs.some(Boolean)) return ''
  // Recheck completed drafts once when their topic rules change.
  const topicKey = tags.length ? { version: 2, tags } : tags
  return hash(JSON.stringify([options.subtitle, topicKey, ...imgs]))
}
module.exports = { normalizeOptions, hash, slots, optionKey }
