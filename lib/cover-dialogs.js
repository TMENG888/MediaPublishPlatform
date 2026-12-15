// Only accept an image operation in the dedicated editor for the current upload.
const dialogs = {
  wechat: ['.weui-desktop-dialog:visible', '编辑封面', '确认'],
  bilibili: ['.vui_dialog--content:visible', '选择封面的截取位置', '确定'],
  xiaohongshu: ['.d-modal:visible', '封面裁剪', '确定'],
  douyin: ['[class*="modalContainer-"]:visible', '编辑封面', '完成'],
  douyinFeed: ['.semi-modal-body:visible', '图片编辑', '确定'],
}

async function clickImageStep(scope, text, check) {
  const button = scope
    .locator('button:visible')
    .filter({ hasText: new RegExp('^\\s*' + text + '\\s*$') })
  if (
    (await button.count()) !== 1 ||
    !(await button.isEnabled()) ||
    /disabled/.test((await button.getAttribute('class')) || '')
  )
    return false
  check()
  await button.click({ timeout: 3600 })
  return true
}

function library(frame) {
  return frame
    .locator('.weui-desktop-dialog:visible')
    .filter({ has: frame.locator('.weui-desktop-upload_global-media') })
    .filter({ hasText: '选择图片' })
}
async function wechatUpload(frame, file, check) {
  const picker = library(frame)
  if (!(await picker.count())) {
    const area = frame.locator('#js_cover_area')
    await area.hover({ timeout: 2300 })
    const open = area.locator('.js_imagedialog:visible').filter({ hasText: '从图片库选择' })
    await open.first().waitFor({ timeout: 1600 })
    if ((await open.count()) !== 1) return false
    check()
    await open.click({ timeout: 3000 })
  }
  const input = picker.locator('.weui-desktop-upload_global-media input[type=file]')
  await input.waitFor({ state: 'attached', timeout: 4000 })
  check()
  await input.setInputFiles(file)
  return true
}
async function confirmCrop(frame, id, file, check) {
  if (id === 'csdn') {
    const dialog = frame
      .locator('.modal__publish-article:visible .preview-box .vue-image-crop-upload:visible')
      .filter({ hasText: '封面图预览' })
      .filter({ hasText: '图片编辑' })
    if ((await dialog.count()) !== 1) return false
    const image = dialog.locator('img.vicp-img')
    if (!(await image.evaluate((el) => el.complete && el.naturalWidth > 0))) return true
    const confirm = dialog
      .locator('.vicp-operate .vicp-operate-btn')
      .filter({ hasText: /^\s*确认上传\s*$/ })
    if ((await confirm.count()) !== 1) return true
    check()
    await confirm.click({ timeout: 2600 })
    await dialog.waitFor({ state: 'hidden', timeout: 12000 })
    return true
  }
  if (id === 'wechat') {
    const picker = library(frame)
    if (await picker.count()) {
      const selected = picker.locator(
        '.weui-desktop-img-picker__item.selected .weui-desktop-img-picker__img-title',
      )
      if ((await selected.count()) === 1 && (await selected.innerText()).trim() === file.name) {
        if (await clickImageStep(picker, '下一步', check))
          await picker.waitFor({ state: 'hidden', timeout: 5000 })
      }
      return true
    }
  }
  if (!dialogs[id]) return false
  const [selector, title, action] = dialogs[id]
  const pane = frame.locator(selector).filter({ has: frame.getByText(title, { exact: true }) })
  if ((await pane.count()) !== 1) return false
  if (id === 'wechat' && !(await pane.getByText(/2\.35\s*[:：]\s*1/).count())) return true
  if (await clickImageStep(pane, action, check)) await pane.waitFor({ state: 'hidden', timeout: 10000 })
  return true
}
module.exports = { confirmCrop, wechatUpload }
