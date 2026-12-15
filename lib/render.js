const sanitize = require('sanitize-html')
const cheerio = require('cheerio')
const Turndown = require('turndown')
const td = new Turndown({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' })
td.use(require('turndown-plugin-gfm').gfm)
function build({ title, items, warnings = [] }) {
  const parts = []
  let source = '',
    list = '',
    next = 0
  function close() {
    if (list) source += '</' + list + '>'
    list = ''
  }
  function flush() {
    close()
    if (!source) return
    const html = sanitize(source, {
      allowedTags: [
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
        'p',
        'br',
        'hr',
        'ol',
        'ul',
        'li',
        'blockquote',
        'em',
        'strong',
        'del',
        'u',
        'a',
        'pre',
        'code',
        'table',
        'tr',
        'tbody',
        'th',
        'td',
        'span',
      ],
      allowedAttributes: { a: ['href'], '*': ['style', 'start'] },
      allowedStyles: {
        '*': {
          color: [/^rgb[a]?\([\d., %]+\)$/i, /^#[a-f0-9]+$/i],
          'background-color': [/^rgb[a]?\([\d., %]+\)$/i, /^#[a-f0-9]+$/i],
          'text-align': [/^(left|center|right|justify)$/],
        },
      },
      allowedSchemes: ['https', 'http'],
      allowProtocolRelative: false,
    })
    const $ = cheerio.load(html, null, false)
    const md = td.turndown(html)
    $('p,li').each((_, n) =>
      $(n).attr(
        'style',
        ($(n).attr('style') || '') +
          ';margin:0 0 8px;line-height:1.625;font-size:16px;overflow-wrap:anywhere',
      ),
    )
    $('h1,h2,h3,h4,h5,h6').each((_, n) => {
      const px = [26, 22, 20, 18, 16, 16][+n.name[1] - 1]
      $(n).attr(
        'style',
        ($(n).attr('style') || '') +
          ';font-weight:600;margin:' +
          px +
          'px 0 8px;font-size:' +
          px +
          'px;line-height:1.4',
      )
    })
    $('pre').attr(
      'style',
      'white-space:pre-wrap;padding:14px;background:#f5f6f8;border-radius:6px;font-size:14px;line-height:1.65',
    )
    $('hr').attr('style', 'border:0;border-top:1px solid #d9dfe6;margin:20px 0')
    $('td,th').attr('style', 'border:1px solid #ccd1da;padding:6px')
    const text = $.root()
      .children()
      .toArray()
      .map((el) => $(el).text())
      .join('\n')
    parts.push({ html: $.html(), md, text })
    source = ''
  }
  for (const b of items) {
    if (b.type === 'image') {
      flush()
      if (b.data && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(b.data))
        parts.push({ image: b.data, width: Number(b.width), align: b.align })
      continue
    }
    const kind = b.type === 'ordered' ? 'ol' : b.type === 'bullet' ? 'ul' : ''
    if (list !== kind || (kind === 'ol' && next !== b.num)) close()
    if (kind && !list) {
      list = kind
      source += '<' + list + (list === 'ol' ? ' start="' + Number(b.num) + '"' : '') + '>'
    }
    next = b.num + 1
    if (b.type === 'divider') {
      source += '<hr>'
      continue
    }
    if (b.type === 'code') {
      source += '<pre><code>' + b.html + '</code></pre>'
      continue
    }
    const tag = kind
      ? 'li'
      : /^heading[1-9]$/.test(b.type)
        ? 'h' + Math.min(6, +b.type.at(-1))
        : b.type === 'table'
          ? 'table'
          : b.type === 'quote'
            ? 'blockquote'
            : 'p'
    source +=
      '<' +
      tag +
      ' style="text-align:' +
      (['center', 'right', 'justify'].includes(b.align) ? b.align : 'left') +
      '">' +
      (b.html || '<br>') +
      '</' +
      tag +
      '>'
  }
  flush()
  const count = parts.reduce((v, p) => v + (p.text || '').replace(/\s/g, '').length, 0)
  const images = parts.filter((p) => p.image).length
  if (!count && !images) throw Error('没有读到可用的正文。')
  return { title, parts, count, images, blocks: items.length, warnings }
}
module.exports = { build }
