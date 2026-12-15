const { setTimeout: sleep } = require('node:timers/promises')
const { confirmCrop, wechatUpload } = require('./cover-dialogs')
const { hash, slots } = require('./options')

const label = (id) => (id === 'douyinFeed' ? '推荐流头图' : id === 'douyin' ? '主页封面' : '封面')
const selectors = {
  wechat: '#js_cover_area .js_cover_preview_new:visible,#js_cover_area .select-cover__preview:visible',
  zhihu:
    'div:has(> .UploadPicture-wrapper) > div img[alt="封面图"],.UploadPicture-wrapper img, .UploadPicture-image,[class*=Cover] img',
  bilibili:
    '.form-item-control .selected-cover[style*="background-image"],.form-item-control [class*=cover] img,.form-item-control [class*=cover] [style*="background-image"]',
  juejin:
    '.coverselector_container img:not([alt="add_cover"]),.coverselector_container [style*="background-image"]',
  csdn: '.article-cover img,.cover-upload img,.cover-upload-box img,.cover-img-box img,.article-cover-box img,.el-form-item:has(.el-form-item__label:text-matches("封面")) img',
  xiaohongshu:
    '.preview-card .preview-delete-cover,.cover-editor img,.cover-preview img,.reader-tabs [class*="cover"] img,.cover-page img',
}
function section(frame, id) {
  const heading = id === 'douyin' ? '封面设置' : '文章头图'
  return frame
    .locator('[class*="new-layout-"]')
    .filter({ has: frame.getByText(heading, { exact: true }) })
}
async function chooser(p, button, file) {
  const [picker] = await Promise.all([
    p.waitForEvent('filechooser', { timeout: 4300 }),
    button.click({ timeout: 3000 }),
  ])
  const accept = await picker.element().getAttribute('accept')
  if (accept && !/image|jpg|jpeg/i.test(accept)) throw Error('上传类型不匹配')
  await picker.setFiles(file)
}
async function upload(fields, id, file, check) {
  const { frame, p } = fields
  if (id === 'douyin' || id === 'douyinFeed') {
    const text = id === 'douyin' ? '点击上传封面图' : '点击上传图片'
    const area = section(frame, id)
    let button = area.locator('[class*="content-upload-"]').getByText(text, { exact: true })
    if (!(await button.isVisible())) {
      if ((await area.count()) !== 1) return false
      await area.hover({ timeout: 2000 })
      button = area
        .getByText(/^(重新上传|点击替换图片|更换图片|更换封面|重新上传图片)$/)
        .filter({ visible: true })
    }
    if ((await button.count()) !== 1 || !(await button.isVisible())) return false
    check()
    await chooser(p, button, file)
    return true
  }
  if (id === 'wechat') {
    const drop = frame.locator('#js_cover_area')
    if (!(await drop.isVisible())) return false
    await drop.scrollIntoViewIfNeeded()
    if (await drop.locator('.js_cover_btn_area,.js_imagedialog').count())
      return wechatUpload(frame, file, check)
    await drop.evaluate(
      (el, { base64, name }) => {
        const dt = new DataTransfer()
        dt.items.add(
          new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], name, {
            type: 'image/jpeg',
          }),
        )
        for (const type of ['dragenter', 'dragover', 'drop']) {
          el.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }))
        }
      },
      { base64: file.buffer.toString('base64'), name: file.name },
    )
    return true
  }
  if (id === 'bilibili') {
    const panel = frame
      .locator('.form-item')
      .filter({ has: frame.getByText('自定义封面', { exact: true }) })
    const toggle = panel.locator('.vui_switch--switch[aria-checked=false]')
    if (await toggle.isVisible()) {
      await toggle.click()
      await sleep(450)
    }
    check()
    const menu = frame
      .locator('.select-method:visible')
      .filter({ has: frame.getByText('本地上传', { exact: true }) })
      .locator('input[type=file]')
    if ((await menu.count()) === 1) {
      await menu.setInputFiles(file)
      return true
    }
    const input = panel.locator('input[type=file]')
    if ((await input.count()) === 1) {
      await input.setInputFiles(file)
      return true
    }
    const selected = panel.locator('.selected-cover')
    if (await selected.count()) await selected.hover({ timeout: 1800 })
    const btn = panel
      .getByText(/^(上传封面|点击上传|上传图片|选择封面|添加封面|重新上传)$/)
      .filter({ visible: true })
      .first()
    if (!(await btn.isVisible())) return false
    await btn.click({ timeout: 2300 })
    await menu.waitFor({ state: 'attached', timeout: 2600 })
    check()
    await menu.setInputFiles(file)
    return true
  }
  if (id === 'xiaohongshu') {
    const open = frame.locator('.reader-tabs').getByText('添加封面', { exact: true })
    if (
      (await open.isVisible()) &&
      !(await frame.locator('.reader-tabs .custom-cover-button').isVisible())
    ) {
      await open.click()
      await sleep(400)
    }
    check()
    const custom = frame.locator('.reader-tabs .custom-cover-button').filter({ hasText: '自定义封面' })
    if (await custom.isVisible()) {
      await chooser(p, custom, file)
      return true
    }
    // A template illustration is not the long article cover.
    if (await frame.locator('.reader-tabs').count()) return false
  }
  const input = frame.locator(
    {
      zhihu: '.UploadPicture-wrapper input.UploadPicture-input[type=file]',
      juejin: '.coverselector_container input[type=file]',
      csdn: '.article-cover input[type=file],.cover-upload input[type=file],.cover-upload-box input[type=file],.article-cover-box input[type=file],input[type=file][aria-label*="封面"],.el-form-item:has(.el-form-item__label:text-matches("封面")) input[type=file]',
      xiaohongshu: 'input[type=file][aria-label="选择封面配图"]',
    }[id],
  )
  if ((await input.count()) !== 1) return false
  await input.setInputFiles(file)
  return true
}
async function applyCovers(fields, t, covers, check) {
  const { frame } = fields
  const notes = [],
    issues = []
  t.managed.covers ||= {}
  const pending = (t.managed.pending ||= {})
  const cropDialog = frame
    .locator(
      'dialog:visible,[role=dialog]:visible,.semi-modal:visible,.Modal:visible,.vui_dialog--content:visible,.weui-desktop-dialog:visible',
    )
    .filter({ hasText: /裁剪|裁切|调整封面|编辑封面|设置封面/ })
  for (const id of slots(t.id)) {
    const crop = covers[id]
    if (!crop) continue
    const key = hash(crop.image),
      name = label(id)
    check()
    const file = {
      name: id + '-' + crop.width + 'x' + crop.height + '.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from(crop.image.split(',')[1], 'base64'),
    }
    const preview = selectors[id]
      ? frame.locator(selectors[id])
      : section(frame, id).locator(
          '[class*="content-child-"] img,[class*="content-child-"] [style*="background-image"]',
        )
    const fingerprint = async () => {
      const value = await preview.evaluateAll((all) =>
        all
          .filter(
            (el) =>
              el.getClientRects().length ||
              el.matches(
                '.coverselector_container img,.coverselector_container [style*="background-image"]',
              ),
          )
          .map((el) =>
            el.matches('.preview-delete-cover')
              ? 'custom-cover-present'
              : el.tagName === 'IMG' && !el.naturalWidth
                ? ''
                : el.currentSrc ||
                  el.src ||
                  el.style.backgroundImage ||
                  el.querySelector('img')?.src ||
                  '',
          )
          .filter((s) => s && s !== 'none' && !s.includes('loading'))
          .join('|'),
      )
      return value ? hash(value) : ''
    }
    const before = await fingerprint()
    const pause = () => {
      issues.push(name + '请在编辑页确认裁剪后重试。')
      if (id === 'douyin' && covers.douyinFeed) issues.push('重试会继续检查推荐流头图。')
      return { notes, issues }
    }
    const continuing = pending[id]?.key === key && (await confirmCrop(frame, id, file, check))
    if (!continuing && (await cropDialog.count())) return pause()
    if (!continuing && pending[id]?.key === key && before && before !== pending[id].before) {
      t.managed.covers[id] = key
      delete pending[id]
    }
    if (t.managed.covers[id] === key && before) {
      notes.push(name + '已显示预览。')
      continue
    }
    try {
      if (!continuing && !(await upload(fields, id, file, check))) {
        issues.push(
          id === 'csdn'
            ? '当前编辑页未显示封面入口。手动打开含封面的设置面板后重试，或下载裁剪图手动补齐。'
            : name + '未找到独立上传入口，可在工作台下载裁剪图后手动设置。',
        )
        continue
      }
      if (!continuing) pending[id] = { key, before }
      let verified = false,
        confirmedDialog = !!continuing
      for (let attempt = 0; attempt < 32; attempt++) {
        await sleep(500)
        check()
        if (await confirmCrop(frame, id, file, check)) {
          confirmedDialog = true
          continue
        }
        if (await cropDialog.count()) return pause()
        const after = await fingerprint()
        if (after && (after !== pending[id].before || (confirmedDialog && id === 'xiaohongshu'))) {
          verified = true
          break
        }
      }
      if (verified) {
        delete pending[id]
        t.managed.covers[id] = key
        notes.push(name + '已显示预览。')
      } else issues.push(name + '已送入上传控件，尚未确认平台预览，请检查裁剪。')
    } catch {
      check()
      issues.push(name + '未确认上传，请在编辑页核对或下载对应尺寸。')
    }
  }
  return { notes, issues }
}
module.exports = { applyCovers }
