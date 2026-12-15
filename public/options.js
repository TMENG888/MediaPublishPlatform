const settings = (() => {
  const by = (id) => document.getElementById(id),
    rules = window.draftRules
  const platforms = () => data?.platforms?.filter((p) => !p.skip) || []
  const slots = () => [
    ...platforms().map((p) => (p.id === 'douyin' ? { id: p.id, name: '抖音 · 主页作品封面' } : p)),
    { id: 'douyinFeed', name: '抖音 · 推荐流文章头图' },
  ]
  const formatRatio = (w, h) => {
    if (w === 1175 && h === 500) return '2.35:1'
    const gcd = (a, b) => (b ? gcd(b, a % b) : a)
    const d = gcd(w, h)
    return w / d + ':' + h / d
  }
  let selectedSizes = {}
  const key = () => by('url').value.trim().split(/[?#]/)[0].replace(/\/$/, '')
  const blanks = () => ({ subtitle: '', tags: [], covers: {}, category: '', summary: '' })
  let active = '',
    model = blanks(),
    sources = {},
    target = '',
    pending = false,
    dirty = false,
    serial = 0
  const cache = new Map()
  let restoring = false
  const escape = (s) =>
    String(s)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
  const sizes = [
    [900, 1500],
    [1175, 500],
    [1200, 675],
    [1200, 800],
    [1200, 900],
    [1080, 1440],
    [1080, 1620],
    [1080, 1080],
    [1080, 1920],
    [960, 640],
  ]
  function counts() {
    const len = model.subtitle.length
    by('subtitleCount').textContent = len + ' / 30'
    by('subtitleCount').title = '抖音标题最多 30 字'
    by('subtitleCount').classList.toggle('warn', len > 30)
    by('tagCount').textContent = model.tags.length ? model.tags.length + ' 个' : '添加'
    const n = Object.keys(model.covers).length
    by('coverCount').textContent = n ? n + ' 个' : '上传'
    by('setCovers').disabled =
      by('setTopics').disabled =
      by('titleCheck').disabled =
      by('subtitle').disabled =
        !!data?.busy || restoring || !active
    by('doneOptions').disabled = pending
  }
  function changed() {
    dirty = true
    serial++
    counts()
    update()
  }
  function load() {
    if (active === key()) {
      counts()
      return
    }
    if (active && !restoring) cache.set(active, { model, sources, dirty })
    restoring = false
    if (cache.size > 3) cache.delete(cache.keys().next().value)
    active = key()
    serial++
    selectedSizes = {}
    const saved = cache.get(active)
    model = saved?.model || blanks()
    sources = saved?.sources || {}
    dirty = !!saved?.dirty
    by('subtitle').value = model.subtitle
    by('shortTitle').value = model.subtitle
    by('category').value = model.category || ''
    by('summaryText').value = model.summary || ''
    by('topicText').value = model.tags.map((x) => '#' + x).join(' ')
    counts()
    if (!saved && match() && data.settings) {
      const rev = serial
      restoring = true
      counts()
      fetch('/api/settings/' + data.article.id)
        .then((r) => {
          if (!r.ok) throw Error()
          return r.json()
        })
        .then((v) => {
          if (!v || rev !== serial) return
          model = v
          by('category').value = model.category || ''
          by('summaryText').value = model.summary || ''
          by('subtitle').value = by('shortTitle').value = model.subtitle
          by('topicText').value = model.tags.map((x) => '#' + x).join(' ')
          restoring = false
          update()
        })
        .catch(() => {
          if (rev === serial) toast('无法恢复本地设置，请刷新工作台。')
        })
    }
  }
  function titles() {
    const original = match() ? data.article.title : ''
    by('titleRows').innerHTML = platforms()
      .map((p) => {
        const v = rules.chooseTitle(p.id, original, model.subtitle)
        const status = !original
          ? '等待读取'
          : v.shorter
            ? v.manual
              ? '副标题' + (v.cut ? ' · 已截取' : '')
              : '原题截取'
            : '飞书原题'
        return (
          '<div class="titleLine">' +
          logo(p.id) +
          '<div><strong>' +
          p.name +
          '</strong> <small class="' +
          (v.shorter ? 'warm' : '') +
          '">' +
          status +
          '</small><div>' +
          escape(v.title) +
          '</div></div><small>' +
          v.title.length +
          (v.limit ? ' / ' + v.limit : ' 字') +
          '</small></div>'
        )
      })
      .join('')
  }
  function tags() {
    by('topicSummary').textContent = '已识别 ' + model.tags.length + ' 个话题'
    const compact = rules.platformTags('wechat', model.tags)
    const preview = by('compactTopics')
    preview.hidden = compact.join('#') === model.tags.join('#')
    preview.textContent = '公众号和 B 站将使用 ' + compact.map((tag) => '#' + tag).join(' ')
    by('tagChips').innerHTML = model.tags
      .map(
        (tag, i) =>
          '<button data-drop="' +
          i +
          '" aria-label="移除 ' +
          escape(tag) +
          '">#' +
          escape(tag) +
          icon('x') +
          '</button>',
      )
      .join('')
    paintIcons()
  }
  const sets = [
    ['横图 · 2.35∶1', '公众号等五个平台', ['wechat', 'zhihu', 'bilibili', 'juejin', 'csdn']],
    ['标题竖图 · 3∶4', '抖音主页', ['douyin']],
    ['画面竖图 · 3∶4', '抖音推荐流、小红书', ['douyinFeed', 'xiaohongshu']],
  ]
  function quickCovers() {
    by('quickCovers').replaceChildren()
    for (const [name, desc, ids] of sets) {
      const button = document.createElement('button'),
        item = model.covers[ids[0]]
      button.innerHTML =
        '<span>' +
        (item ? '<img alt="">' : icon('image-up')) +
        '</span><strong>' +
        name +
        '</strong><small>' +
        desc +
        '</small>'
      if (item) button.querySelector('img').src = item.image
      button.onclick = () => pick(ids.join(','))
      by('quickCovers').append(button)
    }
    by('swapVertical').disabled = !model.covers.douyin || !model.covers.douyinFeed
  }
  function setGroup(ids, bitmap) {
    for (const id of ids) {
      const [width, height] = rules.presets[id]
      sources[id] = { width, height, bitmap, x: 50, y: 50 }
      render(id)
    }
  }
  function coverRows() {
    quickCovers()
    const dims = (id) =>
      model.covers[id]
        ? [model.covers[id].width, model.covers[id].height]
        : selectedSizes[id] || rules.presets[id]
    const groups = new Map()
    for (const p of slots()) {
      const r = formatRatio(...dims(p.id))
      if (!groups.has(r)) groups.set(r, [])
      groups.get(r).push(p)
    }
    by('coverRows').innerHTML = [...groups.entries()]
      .map(
        ([ratio, members]) =>
          '<div class="groupRow"><b>' +
          ratio +
          '</b><small>' +
          members.length +
          ' 个位置</small>' +
          (members.length > 1
            ? '<button class="link small" data-do="group" data-ids="' +
              members.map((p) => p.id).join(',') +
              '">同图用于这组</button>'
            : '') +
          '</div>' +
          members
            .map((p) => {
              const id = p.id,
                src = sources[id],
                item = model.covers[id]
              const [w, h] = dims(id)
              const choices = sizes.filter(
                ([a, b]) =>
                  (a !== 960 || id === 'juejin') && (a !== 1200 || b !== 800 || id !== 'juejin'),
              )
              const slider = src
                ? '<div class="crop"><label>横向<input type="range" min="0" max="100" value="' +
                  src.x +
                  '" data-pos="x"></label><label>纵向<input type="range" min="0" max="100" value="' +
                  src.y +
                  '" data-pos="y"></label></div>'
                : ''
              return (
                '<div class="coverLine" data-id="' +
                id +
                '"><div class="cropBox">' +
                (item ? '<img alt="' + p.name + '封面预览">' : icon('image')) +
                '</div><div class="coverInfo"><strong>' +
                p.name +
                '</strong><select aria-label="' +
                p.name +
                '封面尺寸" ' +
                (item && !src ? 'disabled' : '') +
                '>' +
                choices
                  .map(
                    ([a, b]) =>
                      '<option value="' +
                      a +
                      'x' +
                      b +
                      '" ' +
                      (w === a && h === b ? 'selected' : '') +
                      '>' +
                      a +
                      ' × ' +
                      b +
                      '</option>',
                  )
                  .join('') +
                '</select>' +
                slider +
                '</div><div class="ops"><button data-do="choose" class="link small">' +
                (item ? '换图' : '上传') +
                '</button>' +
                (item
                  ? '<button data-do="download" title="下载裁剪图" aria-label="下载裁剪图">' +
                    icon('download') +
                    '</button><button data-do="remove" title="移除" aria-label="移除">' +
                    icon('x') +
                    '</button>'
                  : '') +
                '</div></div>'
              )
            })
            .join(''),
      )
      .join('')
    by('coverRows')
      .querySelectorAll('img')
      .forEach((img) => (img.src = model.covers[img.closest('[data-id]').dataset.id].image))
    for (const members of groups.values()) {
      const filled = members.filter((p) => model.covers[p.id])
      const empty = members.filter((p) => !model.covers[p.id])
      if (!empty.length) continue
      for (const { id } of filled) {
        const info = by('coverRows').querySelector('[data-id="' + id + '"] .coverInfo')
        const btn = document.createElement('button')
        btn.className = 'link small'
        btn.textContent = '复用到同组空位'
        btn.title = empty.map((p) => p.name).join('、')
        btn.onclick = () => {
          const src = sources[id] || { bitmap: info.parentElement.querySelector('img'), x: 50, y: 50 }
          if (!src.bitmap.width) return
          for (const other of empty) {
            const [width, height] = dims(other.id)
            sources[other.id] = { ...src, width, height }
            render(other.id)
          }
          coverRows()
          changed()
        }
        info.append(btn)
      }
    }
    paintIcons()
  }
  function render(id) {
    const s = sources[id],
      img = s.bitmap
    const w = img.naturalWidth || img.width,
      h = img.naturalHeight || img.height
    const scale = Math.max(s.width / w, s.height / h)
    const canvas = document.createElement('canvas')
    canvas.width = s.width
    canvas.height = s.height
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, s.width, s.height)
    ctx.drawImage(
      img,
      ((s.width - w * scale) * s.x) / 100,
      ((s.height - h * scale) * s.y) / 100,
      w * scale,
      h * scale,
    )
    model.covers[id] = { width: s.width, height: s.height, image: canvas.toDataURL('image/jpeg', 0.9) }
  }
  function pick(id) {
    target = id
    by('chooseImage').value = ''
    by('chooseImage').click()
  }
  function open(tab) {
    if (!by('options').open) by('options').showModal()
    for (const p of ['titles', 'topics', 'covers']) by(p).hidden = p !== tab
    by('options')
      .querySelectorAll('[data-tab]')
      .forEach((b) => b.setAttribute('aria-pressed', b.dataset.tab === tab))
    if (tab === 'titles') titles()
    if (tab === 'topics') tags()
    if (tab === 'covers') coverRows()
    by('options').querySelector('.optBody').scrollTop = 0
  }
  function init() {
    by('category').onchange = () => {
      model.category = by('category').value
      changed()
    }
    by('summaryText').oninput = () => {
      model.summary = by('summaryText').value
      changed()
    }
    for (const id of ['shortTitle', 'subtitle'])
      by(id).oninput = (e) => {
        model.subtitle = e.target.value
        by(id === 'subtitle' ? 'shortTitle' : 'subtitle').value = model.subtitle
        changed()
        if (by('options').open) titles()
      }
    by('titleCheck').onclick = () => open('titles')
    by('setTopics').onclick = () => open('topics')
    by('setCovers').onclick = () => open('covers')
    by('options')
      .querySelectorAll('[data-tab]')
      .forEach((b) => (b.onclick = () => open(b.dataset.tab)))
    by('doneOptions').onclick = () => by('options').close()
    by('topicText').oninput = () => {
      model.tags = rules.topics(by('topicText').value)
      tags()
      changed()
    }
    const setTags = (text) => {
      by('topicText').value = text
      by('topicText').oninput()
    }
    by('examples').onclick = () => setTags(rules.examples)
    by('clearTopics').onclick = () => setTags('')
    by('tagChips').onclick = (e) => {
      const b = e.target.closest('[data-drop]')
      if (b)
        setTags(
          model.tags
            .filter((_, i) => i !== Number(b.dataset.drop))
            .map((t) => '#' + t)
            .join(' '),
        )
    }
    by('mainCover').onclick = () => pick('*')
    by('pickThree').onclick = () => {
      by('threeImages').value = ''
      by('threeImages').click()
    }
    by('threeImages').onchange = async (e) => {
      const files = Array.from(e.target.files),
        doc = active
      if (!files.length) return
      if (
        files.length !== 3 ||
        files.some(
          (f) =>
            f.size > 30 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(f.type),
        )
      )
        return toast('请选择一张横图、两张竖图，每张不超过 30 MB。')
      pending = true
      update()
      try {
        const imgs = []
        for (const file of files) {
          const img = await createImageBitmap(file)
          if (img.width * img.height > 60000000) throw Error()
          imgs.push(img)
        }
        if (doc !== active) return
        const wide = imgs.filter((img) => img.width > img.height),
          portrait = imgs.filter((img) => img.width < img.height)
        if (wide.length !== 1 || portrait.length !== 2)
          return toast('需要一张横图、两张竖图。现有封面已保留。')
        ;[...wide, ...portrait].forEach((img, i) => setGroup(sets[i][2], img))
        changed()
        coverRows()
        toast('已分配到 8 个位置，请核对两张竖图的顺序。')
      } catch {
        toast('图片过大或无法读取。')
      } finally {
        pending = false
        update()
      }
    }
    by('swapVertical').onclick = async () => {
      const doc = active
      const bitmap = async (id) => {
        if (sources[id]) return sources[id].bitmap
        const img = new Image()
        img.src = model.covers[id].image
        await img.decode()
        return img
      }
      const [first, second] = await Promise.all([bitmap('douyin'), bitmap('douyinFeed')])
      if (doc !== active) return
      const share = model.covers.xiaohongshu?.image === model.covers.douyinFeed.image
      setGroup(['douyin'], second)
      setGroup(share ? ['douyinFeed', 'xiaohongshu'] : ['douyinFeed'], first)
      changed()
      coverRows()
    }
    by('removeAllCovers').onclick = () => {
      sources = {}
      model.covers = {}
      coverRows()
      changed()
    }
    by('chooseImage').onchange = async (e) => {
      const file = e.target.files[0]
      if (!file) return
      if (file.size > 30 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
        return toast('请选择 30 MB 以内的 JPG、PNG 或 WebP 图片。')
      pending = true
      update()
      const doc = active,
        chosen = target
      try {
        const bitmap = await createImageBitmap(file)
        if (doc !== active) return
        if (bitmap.width * bitmap.height > 60000000) {
          bitmap.close()
          return toast('图片分辨率过大，请缩小后再试。')
        }
        for (const { id } of slots()) {
          if (chosen === '*' ? id === 'douyinFeed' || model.covers[id] : !chosen.split(',').includes(id))
            continue
          const [width, height] = by('coverRows')
            .querySelector('[data-id="' + id + '"] select')
            .value.split('x')
            .map(Number)
          sources[id] = { bitmap, width, height, x: 50, y: 50 }
          render(id)
        }
        changed()
        coverRows()
      } catch {
        toast('图片读取失败，请换一张图片。')
      } finally {
        pending = false
        update()
      }
    }
    by('coverRows').oninput = (e) => {
      const row = e.target.closest('[data-id]'),
        id = row.dataset.id,
        src = sources[id]
      if (!src) {
        if (e.target.tagName === 'SELECT') {
          selectedSizes[id] = e.target.value.split('x').map(Number)
          coverRows()
        }
        return
      }
      if (e.target.dataset.pos) src[e.target.dataset.pos] = Number(e.target.value)
      else if (e.target.tagName === 'SELECT')
        [src.width, src.height] = e.target.value.split('x').map(Number)
      render(id)
      row.querySelector('img').src = model.covers[id].image
      quickCovers()
      changed()
      if (e.target.tagName === 'SELECT') coverRows()
    }
    by('coverRows').onclick = (e) => {
      const b = e.target.closest('[data-do]')
      if (!b) return
      if (b.dataset.do === 'group') return pick(b.dataset.ids)
      const id = b.closest('[data-id]').dataset.id
      if (b.dataset.do === 'choose') pick(id)
      if (b.dataset.do === 'remove') {
        delete model.covers[id]
        delete sources[id]
        coverRows()
        changed()
      }
      if (b.dataset.do === 'download') {
        const el = document.createElement('a'),
          c = model.covers[id]
        el.download = id + '-' + c.width + 'x' + c.height + '.jpg'
        el.href = c.image
        el.click()
      }
    }
  }
  return {
    init,
    load,
    loading: () => restoring || pending,
    changed: () => dirty,
    options: () => model,
    applied: () => {
      dirty = false
    },
    reset: () => {
      serial++
      restoring = false
      active = ''
      model = blanks()
      sources = {}
      dirty = false
      cache.clear()
      by('subtitle').value = by('topicText').value = by('shortTitle').value = ''
    },
  }
})()
