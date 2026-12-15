;(function (root) {
  const presets = {
    wechat: [1175, 500, 64],
    zhihu: [1200, 675, 100],
    bilibili: [1200, 675, 50],
    juejin: [960, 640, 80],
    csdn: [1200, 675, 100],
    xiaohongshu: [1080, 1440, 0],
    douyin: [1080, 1440, 30],
    douyinFeed: [1080, 1440, 0],
  }
  const examples = '#AI #人工智能 #AI Agent #智能体 #大模型 #Agent开发 #Agent架构 #AI技术'
  function topics(raw = '') {
    const parts = String(raw)
      .normalize('NFC')
      .replaceAll('＃', '#')
      .split(/[#\n,，、;；]+/u)
    const result = new Map()
    for (const p of parts) {
      const tag = p.trim().replace(/\s+/g, ' ')
      if (tag && !result.has(tag.toLowerCase())) result.set(tag.toLowerCase(), tag)
    }
    return [...result.values()]
  }
  function platformTags(id, tags) {
    if (id === 'juejin' || id === 'csdn') return []
    if (id === 'wechat' || id === 'bilibili')
      return topics(tags.map((tag) => tag.replace(/[\s\u200b-\u200f]+/gu, '')).join('#'))
    return tags
  }
  function clip(s, n) {
    let out = ''
    for (const { segment } of new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(s)) {
      if (out.length + segment.length > n) break
      out += segment
    }
    return out.trimEnd()
  }
  function chooseTitle(id, original, subtitle = '', max = -1) {
    const cap = presets[id]?.[2] || 0
    const limit = max > 0 ? (id === 'douyin' ? Math.min(30, max) : max) : cap
    const shorter = limit > 0 && original.length > limit
    const manual = shorter && !!subtitle.trim()
    const source = manual ? subtitle.trim() : original
    return {
      title: shorter ? clip(source, limit) : original,
      limit,
      shorter,
      manual,
      cut: shorter && source.length > limit,
    }
  }
  const api = { presets, topics, platformTags, examples, chooseTitle }
  if (typeof module !== 'undefined') module.exports = api
  else root.draftRules = api
})(globalThis)
