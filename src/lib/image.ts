// 絵文字の画像をつくる（flow.make）。入れたもの（写真、文字）を、透明の地の正方形の PNG にする。
// 画像は端末の中で描くだけ。送るのは「追加」を押したとき（blossom.ts）。

/** 書き出す大きさ。どのクライアントでもくっきり見え、軽い（オーナーに確かめるまでの初期値）。 */
export const OUTPUT = 256
/** 正方形の中で絵が占める割合。縁に少し余白を残す。 */
export const FILL = 0.92

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface View {
  /** 1 で台いっぱいに収まる大きさ。 */
  zoom: number
  /** 台の幅に対する、中心からのずれ（-0.5〜0.5）。 */
  dx: number
  dy: number
}

export const START_VIEW: View = { zoom: 1, dx: 0, dy: 0 }

/** 絵の見えている部分（box）を、size の正方形の中に、縦横比を保って収める位置。 */
export function placement(box: Box, size: number, view: View = START_VIEW): Box {
  const fit = (size * FILL) / Math.max(box.w, box.h)
  const s = fit * clamp(view.zoom, 0.4, 6)
  const w = box.w * s
  const h = box.h * s
  return { x: (size - w) / 2 + view.dx * size, y: (size - h) / 2 + view.dy * size, w, h }
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v))
}

/**
 * 透明な余白を除いた、絵のある範囲。アルファのない画像（写真）は全体。
 * data は RGBA、幅 w・高さ h。threshold より薄いところは余白とみなす。
 */
export function alphaBounds(data: Uint8ClampedArray, w: number, h: number, threshold = 12): Box | null {
  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1
  let transparent = false
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = data[(y * w + x) * 4 + 3]!
      if (a < 250) transparent = true
      if (a <= threshold) continue
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  if (maxX < 0) return null
  if (!transparent) return { x: 0, y: 0, w, h }
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
}

export type Picture = { kind: 'image'; bitmap: CanvasImageSource; width: number; height: number; box: Box; alt: string }
export type Lettering = { kind: 'text'; text: string; color: string }
export type Source = Picture | Lettering

/** 画像（Blob）を読み、透明な余白を除いた範囲を測る。 */
export async function pictureFrom(blob: Blob, alt = ''): Promise<Picture> {
  if (!blob.type.startsWith('image/')) throw new Error('not an image')
  const bitmap = await createImageBitmap(blob)
  return measure(bitmap, bitmap.width, bitmap.height, alt)
}

function measure(bitmap: CanvasImageSource, width: number, height: number, alt: string): Picture {
  // 速さのため、長い辺を256にして測る
  const k = Math.min(1, 256 / Math.max(width, height))
  const w = Math.max(1, Math.round(width * k))
  const h = Math.max(1, Math.round(height * k))
  const c = canvas(w, h)
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(bitmap, 0, 0, w, h)
  const b = alphaBounds(ctx.getImageData(0, 0, w, h).data, w, h) ?? { x: 0, y: 0, w, h }
  const box = { x: b.x / k, y: b.y / k, w: b.w / k, h: b.h / k }
  return { kind: 'image', bitmap, width, height, box, alt }
}

function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

/** 文字の絵文字：英数字・かな・漢字を、丸い太字で。縁は白。絵文字の記号は描かない（ほかの会社の絵になるため）。 */
export function letteringText(raw: string): string {
  const seg = new Intl.Segmenter('ja', { granularity: 'grapheme' })
  return [...seg.segment(raw.normalize('NFC'))]
    .map((s) => s.segment)
    .filter((g) => !/\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u.test(g))
    .filter((g) => g.trim())
    .slice(0, 6)
    .join('')
}

/** 行に分ける：4文字までは1行、それより長ければ2行。 */
export function letteringLines(text: string): string[] {
  const seg = new Intl.Segmenter('ja', { granularity: 'grapheme' })
  const g = [...seg.segment(text)].map((s) => s.segment)
  if (g.length <= 4) return [g.join('')]
  const half = Math.ceil(g.length / 2)
  return [g.slice(0, half).join(''), g.slice(half).join('')]
}

/** source を size の正方形に描く（透明の地）。 */
export function draw(ctx: CanvasRenderingContext2D, source: Source, size: number, view: View = START_VIEW, font = 'system-ui', outline = '#fff') {
  ctx.clearRect(0, 0, size, size)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  if (source.kind === 'image') {
    const p = placement(source.box, size, view)
    const s = p.w / source.box.w
    ctx.drawImage(source.bitmap, p.x - source.box.x * s, p.y - source.box.y * s, source.width * s, source.height * s)
    return
  }
  const lines = letteringLines(source.text)
  if (!lines[0]) return
  // いちばん長い行が、幅の FILL に収まる大きさ
  const probe = 100
  ctx.font = `800 ${probe}px ${font}`
  const widest = Math.max(...lines.map((l) => ctx.measureText(l).width), 1)
  const stroke = size * 0.06
  const byWidth = (probe * (size * FILL - stroke * 2)) / widest
  const byHeight = (size * FILL - stroke * 2) / (lines.length * 1.05)
  const px = Math.min(byWidth, byHeight)
  ctx.font = `800 ${px}px ${font}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  ctx.lineWidth = stroke * 2
  ctx.strokeStyle = outline
  ctx.fillStyle = source.color
  const lh = px * 1.05
  const top = size / 2 - (lh * (lines.length - 1)) / 2 + view.dy * size
  lines.forEach((l, i) => {
    const y = top + i * lh
    ctx.strokeText(l, size / 2 + view.dx * size, y)
    ctx.fillText(l, size / 2 + view.dx * size, y)
  })
}

/** 書き出す。PNG（透明の地を保つ）。 */
export async function exportPng(source: Source, view: View, font: string, outline: string): Promise<Uint8Array> {
  const c = canvas(OUTPUT, OUTPUT)
  const ctx = c.getContext('2d')!
  if (source.kind === 'text') await document.fonts?.load(`800 32px ${font}`, source.text).catch(() => [])
  draw(ctx, source, OUTPUT, view, font, outline)
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'))
  if (!blob) throw new Error('not encoded')
  return new Uint8Array(await blob.arrayBuffer())
}
