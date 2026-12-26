// 1本の線（pattern.stage）。静かなときはまっすぐ、声が出ると左にだけ針のように震える。
// 上がAI、下が自分。自分の声はマイクの音の大きさと高さで、AIの声は字幕の進みで動く。
// パソコンの広いウインドウ（html の data-desk="three"）では、線を横に寝かせる。左がAI、右が自分。
// AIの字は線の上、自分の字は線の下にあるので、針はそれぞれ字のない側に出る（左では下、右では上）。

import { THREE } from '../lib/desk'

export type Mood = 'idle' | 'listening' | 'thinking' | 'speaking'

/** 線を分ける数。横に寝かせると長くなるので、倍に分けて、針の細さと広がりを縦のときとそろえる */
const N = 360
const FINE = 2
/** 横に寝かせた線。y は tokens.css の --line-across、edge と frame は --across-edge と同じ値。turn より左では針が下に出る（真ん中の確認にかからない所まで） */
export const ACROSS = { y: 0.5, edge: 0.03, frame: 1440, turn: 0.33 }
/** 横に寝かせた線の、左右の余白 */
export const acrossEdge = (width: number) => Math.max(width * ACROSS.edge, (width - ACROSS.frame) / 2)
const AI = 0.13
const YOU = 0.85

export class Wave {
  mood: Mood = 'idle'
  private readonly ctx: CanvasRenderingContext2D | null
  private readonly values = new Float32Array(N * FINE)
  private readonly gaps = new Float32Array(N * FINE)
  private readonly tint = new Float32Array(N * FINE)
  private voice: Uint8Array | null = null
  private sparks: { pos: number; w: number; amp: number; life: number; decay: number }[] = []
  private w = 0
  private h = 0
  private time = 0
  private energy = 0
  private target = 0
  private focus = AI
  private frame = 0
  private still = 0
  private last = 0
  /** 線を横に寝かせているか */
  private across = false
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)')
  private readonly wide = matchMedia(THREE)
  private readonly onResize = () => this.resize()

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')
    for (let i = 0; i < N * FINE; i++) {
      const a = Math.sin(i * 0.27) * Math.cos(i * 0.13)
      const b = Math.sin(i * 0.79 + 0.8)
      this.gaps[i] = a > 0.58 || b < -0.74 ? 0.04 : 0.35 + 0.65 * Math.abs(b)
      this.tint[i] = Math.max(0, Math.sin(i * 0.19 + 0.5))
    }
    addEventListener('resize', this.onResize)
    this.wide.addEventListener('change', this.onResize)
    this.resize()
  }

  destroy() {
    cancelAnimationFrame(this.frame)
    removeEventListener('resize', this.onResize)
    this.wide.removeEventListener('change', this.onResize)
  }

  set(mood: Mood) {
    this.mood = mood
    if (mood !== 'listening') this.voice = null
    if (mood === 'idle') this.target = 0
    this.wake()
  }

  /** マイクの周波数の並び（0〜255）。 */
  hear(freq: Uint8Array) {
    this.voice = freq
    let sum = 0
    const n = Math.min(160, freq.length)
    for (let i = 2; i < n; i++) sum += freq[i]!
    this.target = Math.min(1, Math.max(0, sum / n / 255 - 0.12) * 2.2)
    this.wake()
  }

  /** 字幕の1文字ごと。 */
  say(char: string) {
    this.target = /[、。？！,.?!\s]/.test(char) ? 0.06 : 0.55 + Math.random() * 0.45
    this.wake()
  }

  private resize() {
    const r = Math.min(devicePixelRatio || 1, 2)
    this.w = innerWidth
    this.h = innerHeight
    this.canvas.width = Math.round(this.w * r)
    this.canvas.height = Math.round(this.h * r)
    this.ctx?.setTransform(r, 0, 0, r, 0, 0)
    this.wake()
  }

  private wake() {
    this.still = 0
    if (!this.frame) this.frame = requestAnimationFrame(this.tick)
  }

  private readonly tick = (now: number) => {
    // 120Hzの画面でも60回まで
    if (now - this.last >= 15) {
      this.last = now
      // 字の置き方（desktop.css）と、いつも同じ印で決める
      this.across = document.documentElement.dataset.desk === 'three'
      this.step()
      this.draw()
      // 静かになって1秒ほどしたら描くのをやめる（電池のため）
      this.still = this.mood === 'idle' && this.energy < 0.004 ? this.still + 1 : 0
    }
    this.frame = this.still > 60 ? 0 : requestAnimationFrame(this.tick)
  }

  private step() {
    const calm = this.calm.matches
    const fine = this.across ? FINE : 1
    const n = N * fine
    this.time += 0.085
    // 横に寝かせたときは、AIと自分を左右の鏡にする
    let to = this.mood === 'listening' ? (this.across ? 1 - AI : YOU) : AI
    if (this.mood === 'thinking') {
      to = 0.5 + 0.32 * Math.sin(performance.now() / 520)
      this.target = calm ? 0.1 : 0.2
    }
    this.focus += (to - this.focus) * 0.085
    this.energy += (this.target - this.energy) * (this.target > this.energy ? 0.34 : 0.22)
    const e = this.energy
    if (!calm && e > 0.14 && Math.random() < 0.65) {
      for (let k = Math.random() > 0.5 ? 2 : 1; k--; )
        this.sparks.push({
          pos: Math.min(0.96, Math.max(0.04, this.focus + ((Math.random() - 0.5) * 0.26) / fine)),
          w: (0.006 + Math.random() * 0.015) / fine,
          amp: (0.45 + Math.random() * 0.9) * e,
          life: 1,
          decay: 0.18 + Math.random() * 0.22,
        })
    }
    this.sparks = this.sparks.filter((s) => (s.life -= s.decay) > 0)
    const spread = 0.14 + e * 0.13
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1)
      const f = t * fine
      const d = (t - this.focus) * fine
      const env = Math.exp(-(d * d) / (2 * spread * spread))
      let shape: number
      if (this.voice) {
        // 真ん中が低い音、離れるほど高い音
        const bin = 2 + Math.floor(Math.min(1, Math.abs(d) * 2.6) * 150)
        shape = Math.pow((this.voice[bin] ?? 0) / 255, 1.8) * (0.7 + 0.6 * Math.abs(Math.sin(i * 1.7 + this.time * 3)))
      } else {
        const raw = Math.abs(
          Math.sin(f * 95 + this.time * 4.7) * 0.42 + Math.cos(f * 173 - this.time * 7.1) * 0.35 + Math.sin(f * 289 + this.time * 11.3) * 0.23,
        )
        shape = e * Math.pow(raw, 2.35) * 1.45
      }
      let boost = 0
      for (const s of this.sparks) {
        const q = (t - s.pos) / s.w
        if (Math.abs(q) < 2.2) boost += Math.exp(-(q * q)) * s.amp * s.life
      }
      const to2 = Math.max(0, Math.min(1.5, shape * env + boost))
      this.values[i]! += (to2 - this.values[i]!) * (to2 > this.values[i]! ? 0.65 : 0.42)
    }
  }

  private draw() {
    const c = this.ctx
    if (!c) return
    c.clearRect(0, 0, this.w, this.h)
    const across = this.across
    const n = across ? N * FINE : N
    // 線そのものの位置と、線に沿った始まりと刻み
    const base = Math.floor(across ? this.h * ACROSS.y : this.w / 2) + 0.5
    const start = across ? acrossEdge(this.w) : this.h * 0.09
    const step = (across ? this.w - 2 * start : this.h * 0.81) / (n - 1)
    const reach = across ? Math.min(72, this.h * 0.11) : Math.min(46, Math.max(28, this.w * 0.036))
    let px = across ? start : base
    let py = across ? base : start
    for (let i = 0; i < n; i++) {
      const along = start + i * step
      const amp = this.values[i]!
      const needle = amp > 0.008 ? amp * reach : 0
      const off = across && i / (n - 1) < ACROSS.turn ? base + needle : base - needle
      const x = across ? along : off
      const y = across ? off : along
      if (i) {
        const gap = this.gaps[i]!
        const alpha = Math.min(1, (gap * 0.58 + Math.min(1, amp * 1.45) * 0.92) * (0.84 + 0.16 * Math.sin(this.time * 1.15 + i * 0.24)))
        if (alpha >= 0.08 && (gap > 0.06 || amp > 0.05)) {
          const lime = amp > 0.06 && (this.tint[i]! > 0.45 || Math.random() > 0.55)
          // 線の色は tokens.css の --line-voice と --line-still と同じ値
          if (lime) this.stroke(px, py, x, y, 3.4, `rgba(212,228,162,${(Math.min(0.42, amp * 0.55) * alpha * 0.8).toFixed(3)})`)
          this.stroke(px, py, x, y, amp > 0.18 ? 1.35 : 1, `rgba(${lime ? '232,242,184' : '255,255,255'},${alpha.toFixed(3)})`)
        }
      }
      px = x
      py = y
    }
  }

  private stroke(x1: number, y1: number, x2: number, y2: number, width: number, color: string) {
    const c = this.ctx!
    c.strokeStyle = color
    c.lineWidth = width
    c.beginPath()
    c.moveTo(x1, y1)
    c.lineTo(x2, y2)
    c.stroke()
  }
}
