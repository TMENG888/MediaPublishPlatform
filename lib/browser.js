const { chromium } = require('playwright-core')
const path = require('node:path'),
  os = require('node:os')
const profile = path.join(process.env.LOCALAPPDATA || os.homedir(), 'DraftFlow', 'Browser')
let pending
async function launch() {
  for (const channel of ['chrome', 'msedge', undefined]) {
    try {
      const ctx = await chromium.launchPersistentContext(profile, {
        channel,
        headless: false,
        viewport: null,
        locale: 'zh-CN',
        args: ['--no-first-run', '--disable-session-crashed-bubble'],
      })
      ctx.on('close', () => {
        pending = null
      })
      return ctx
    } catch (e) {
      if (!/doesn.t exist|not found|is not installed/i.test(e.message)) break
    }
  }
  pending = null
  throw Error('无法启动独立浏览器，请关闭旧的 DraftFlow 浏览器窗口，并检查是否安装 Chrome 或 Edge。')
}
function context() {
  return (pending ||= launch())
}
function useContext(ctx) {
  pending = Promise.resolve(ctx)
  ctx.once('close', () => {
    pending = null
  })
}
async function newPage() {
  const ctx = await context()
  const page = ctx.pages().find((p) => p.url() === 'about:blank') || (await ctx.newPage())
  page.setDefaultTimeout(5500)
  return page
}
module.exports = { newPage, profile, context, useContext }
