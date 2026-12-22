// 線のアイコン（foundation.family）。24の枠、線の太さ1.75、端は丸、色は currentColor。SF Symbols は使わない。
// 戻る・閉じる・追加・検索・コピー・チェック・その他・› は家族で同じ形。

const PATHS: Record<string, string> = {
  back: 'M15 5 8 12l7 7',
  chevron: 'm9.5 6 6 6-6 6',
  plus: 'M12 5v14M5 12h14',
  check: 'm5.5 12.5 4 4 9-9',
  close: 'M6 6l12 12M18 6 6 18',
  copy: 'M9 9h10v10H9V9ZM5 15V5h10',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM15.3 15.3 20 20',
  share: 'M12 15V4M8 7.5 12 4l4 3.5M6 11v8.5h12V11',
  pin: 'M12 21s-6-5.6-6-11a6 6 0 1 1 12 0c0 5.4-6 11-6 11ZM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  clock: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM12 8v4.5l3 2',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM3 19.5c0-3 2.7-5 6-5s6 2 6 5M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.8c1.8.6 3 2.2 3 4.7',
  attach: 'M8 4.5h6l4 4v11H8v-15ZM14 4.5v4h4M5.5 8v13h9',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  calendar: 'M5 6.5h14v13H5v-13ZM5 10.5h14M9 4v4M15 4v4',
  inbox: 'M4.5 13.5 7 5.5h10l2.5 8v5h-15v-5ZM4.5 13.5h4.5l1 2h4l1-2h4.5',
  calendars: 'M4.5 6.5h15v13h-15v-13ZM4.5 10h15M8.5 13h.01M12 13h.01M15.5 13h.01M8.5 16.5h.01M12 16.5h.01M15.5 16.5h.01',
  compact: 'M6 9.5h12a2.5 2.5 0 0 1 0 5H6a2.5 2.5 0 0 1 0-5ZM10 9.5v5M14 9.5v5',
  stack: 'M7 5.5h10a2.5 2.5 0 0 1 0 5H7a2.5 2.5 0 0 1 0-5ZM7 13.5h10a2.5 2.5 0 0 1 0 5H7a2.5 2.5 0 0 1 0-5Z',
  detail: 'M5.5 5.5h13v6h-13v-6ZM5.5 14.5h13v4h-13v-4ZM8 8.5h6',
  list: 'M5.5 5.5h13v8h-13v-8ZM5.5 16.5h13M5.5 19.5h9',
}

export function icon(name: keyof typeof PATHS | string, extraClass = ''): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', `icon ${extraClass}`.trim())
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  const path = document.createElementNS(NS, 'path')
  path.setAttribute('d', PATHS[name] ?? '')
  svg.append(path)
  return svg
}
