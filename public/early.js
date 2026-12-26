// つながるまでに話したことを取っておく（src/lib/early.ts の、音を扱う側）。音はこのページの中だけを通る。
// つながる前：外へは無音を出し、聞いた音をためる。
// つながったら：ためた分から出す。黙っているところは飛ばして、いまの声に追い付く。追い付いたら、聞いた音をそのまま出す。

const BLOCK = 128
/** ためておく長さ（秒）。これより前は捨てる */
const KEEP_S = 12
/** 声の前と切れ目に残す静けさ（秒） */
const GAP_S = 0.24

class Early extends AudioWorkletProcessor {
  constructor() {
    super()
    this.max = Math.ceil((KEEP_S * sampleRate) / BLOCK)
    this.gap = Math.ceil((GAP_S * sampleRate) / BLOCK)
    this.kept = []
    this.open = false
    this.floor = 0.004
    this.still = 0
    this.port.onmessage = ({ data }) => {
      if (data === 'open') {
        // 話し始めるまでの静けさは捨てる
        const first = this.kept.findIndex((b) => b.loud)
        this.kept = first < 0 ? [] : this.kept.slice(Math.max(0, first - this.gap))
        this.open = true
        this.still = 0
      } else if (data === 'clear') this.kept = []
    }
  }

  process([input], [output]) {
    const out = output[0]
    const mic = input[0]
    if (mic) this.keep(mic)
    if (!this.open) return true
    let next = this.kept.shift()
    // 遅れているあいだは、黙っているところを飛ばす
    while (next && this.kept.length && !next.loud && this.still >= this.gap) next = this.kept.shift()
    if (!next) return true
    this.still = next.loud ? 0 : this.still + 1
    out.set(next.sound)
    return true
  }

  keep(mic) {
    let sum = 0
    for (const v of mic) sum += v * v
    const rms = Math.sqrt(sum / mic.length)
    // まわりの音の大きさ。静かになればすぐ下げ、うるさくなるときはゆっくり上げる
    this.floor += (rms - this.floor) * (rms < this.floor ? 0.1 : 0.0005)
    this.kept.push({ sound: mic.slice(), loud: rms > Math.max(0.004, Math.min(0.03, this.floor * 2.5)) })
    if (this.kept.length > this.max) this.kept.shift()
  }
}

registerProcessor('early', Early)
