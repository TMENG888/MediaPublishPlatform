const { createHash } = require('node:crypto')
const { presets, topics } = require('../public/rules')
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
  return { subtitle, tags, covers }
}
function slots(id) {
  return id === 'douyin' ? ['douyin', 'douyinFeed'] : [id]
}
function optionKey(options, id) {
  const imgs = slots(id).map((slot) => options.covers[slot]?.image || '')
  if (!options.subtitle && !options.tags.length && !imgs.some(Boolean)) return ''
  return hash(JSON.stringify([options.subtitle, options.tags, ...imgs]))
}
module.exports = { normalizeOptions, hash, slots, optionKey }
