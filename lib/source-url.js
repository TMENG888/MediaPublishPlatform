function normalize(raw) {
  const invalid = () => {
    throw Error('请粘贴完整的飞书文档或知识库链接。')
  }
  let u
  try {
    u = new URL(String(raw).trim())
  } catch {
    invalid()
  }
  if (
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    u.port ||
    !/(^|\.)(feishu\.cn|larksuite\.com)$/.test(u.hostname) ||
    !/^\/(docx|docs|wiki)\/[a-zA-Z0-9_-]{6,100}\/?$/.test(u.pathname)
  )
    invalid()
  return u.origin + u.pathname.replace(/\/$/, '')
}
module.exports = { normalize }
