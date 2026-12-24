// 決まった文を、AIの声で読む（flow.voice）。GPT-Live と話していないときの返事と、GPT-Live が確認をそのまま読めなかったときの読み直しに使う。端末の読み上げは使わない。
// 会話のモデルは言い換えることがあるので、読んだ文字を受け取り、頼んだ文と同じだったときだけ 'end' を返す。

import { geminiSpeech, openReader, READER, type Access } from './ai'
import { sharedAudio } from './voice'

/** 'end' は最後まで、頼んだとおりに読めた。'off' は読んだ文が違った。'cap' は途中で切れた。'none' は声が出なかった。 */
export type Spoken = 'end' | 'off' | 'cap' | 'none'

const RATE = 24_000
/** 声が出始めるまで、次の声が届くまで */
const START_MS = 8_000
const NEXT_MS = 10_000

const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u{FE0F}\u{200D}\u{20E3}]+/u
const bare = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}\p{Extended_Pictographic}\p{Regional_Indicator}]/gu, '')

/** 読んだ文が、頼んだ文と同じか。句読点と記号の違いは見ない。絵文字は名前で読むので、その場所だけ短いことばを許す。 */
export function sameWords(text: string, heard: string): boolean {
  const pattern = text
    .normalize('NFKC')
    .split(/[。\n]/)
    .map((line) => {
      const parts = line.split(new RegExp(`(${EMOJI.source})`, 'u'))
      // 絵文字だけの行（リアクション）は、読み飛ばしたら同じとみなさない
      const alone = parts.every((p, i) => i % 2 === 1 || !bare(p))
      return parts.map((p, i) => (i % 2 ? `.{${alone ? 1 : 0},20}` : bare(p))).join('')
    })
    .join('')
  return new RegExp(`^${pattern}$`, 'u').test(bare(heard))
}

/** 届いた分から続けて鳴らす。鳴り終わりは、音そのものの終わりで知る。 */
class Player {
  private at = 0
  private readonly nodes = new Set<AudioBufferSourceNode>()
  private empty: () => void = () => {}
  constructor(
    private readonly audio: AudioContext,
    private readonly onStart: () => void,
  ) {}
  add(samples: Float32Array<ArrayBuffer>) {
    if (!samples.length) return
    const buffer = this.audio.createBuffer(1, samples.length, RATE)
    buffer.copyToChannel(samples, 0)
    const node = this.audio.createBufferSource()
    node.buffer = buffer
    node.connect(this.audio.destination)
    node.onended = () => {
      this.nodes.delete(node)
      if (!this.nodes.size) this.empty()
    }
    if (!this.at) this.onStart()
    const from = Math.max(this.audio.currentTime + 0.08, this.at)
    this.at = from + buffer.duration
    this.nodes.add(node)
    node.start(from)
  }
  get began() {
    return this.at > 0
  }
  /** 全部鳴り終えたら true。電話などで音が止まったままなら false。 */
  drained(): Promise<boolean> {
    if (!this.nodes.size) return Promise.resolve(true)
    const left = Math.max(0, this.at - this.audio.currentTime) * 1000
    return new Promise((resolve) => {
      const cap = setTimeout(() => resolve(false), left + 3_000)
      this.empty = () => (clearTimeout(cap), resolve(true))
    })
  }
  stop() {
    for (const n of this.nodes) {
      n.onended = null
      n.stop()
    }
    this.nodes.clear()
  }
}

/** 16ビットの音の並びを、小数にする。 */
function floats(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out = new Float32Array(bytes.length >> 1)
  for (let i = 0; i < out.length; i++) out[i] = v.getInt16(i * 2, true) / 0x8000
  return out
}
const unbase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

/** 音をすべて player に渡し終えたら返る。'end' は頼んだとおり、'off' は違った、null は途中でだめになった。 */
type Source = (a: Access, text: string, player: Player, signal: AbortSignal) => Promise<'end' | 'off' | null>

const openai: Source = (a, text, player, signal) =>
  new Promise((resolve) => {
    const ws = openReader(a)
    let heard = ''
    let rest: Uint8Array = new Uint8Array()
    let timer = setTimeout(() => finish(null), START_MS)
    const finish = (r: 'end' | 'off' | null) => {
      clearTimeout(timer)
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null
      ws.close()
      resolve(r)
    }
    signal.addEventListener('abort', () => finish(null))
    ws.onerror = ws.onclose = () => finish(null)
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'session.update', session: READER }))
      const input = [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }]
      ws.send(JSON.stringify({ type: 'response.create', response: { conversation: 'none', output_modalities: ['audio'], input } }))
    }
    ws.onmessage = (m) => {
      const e = JSON.parse(String(m.data)) as { type: string; delta?: string; transcript?: string; response?: { status?: string } }
      if (e.type === 'error') return finish(null)
      if (e.type === 'response.output_audio.delta') {
        clearTimeout(timer)
        timer = setTimeout(() => finish(null), NEXT_MS)
        const more = unbase64(e.delta ?? '')
        const all = new Uint8Array(rest.length + more.length)
        all.set(rest)
        all.set(more, rest.length)
        const even = all.length & ~1
        rest = all.slice(even)
        player.add(floats(all.subarray(0, even)))
      }
      if (e.type === 'response.output_audio_transcript.done') heard += e.transcript ?? ''
      if (e.type === 'response.done') finish(e.response?.status === 'completed' ? (sameWords(text, heard) ? 'end' : 'off') : null)
    }
  })

/** Gemini の読み上げは、渡した文をそのまま読む専用のモデル。読んだ文字は返らない。 */
const gemini: Source = async (a, text, player, signal) => {
  // <笑い> のような形は、読まれずに指示になるので、字として読ませる
  const got = await geminiSpeech(a, text.replaceAll('<', '＜').replaceAll('>', '＞'), signal)
  if (!got) return null
  const bytes = unbase64(got)
  player.add(floats(bytes.subarray(dataAt(bytes), bytes.length)))
  return 'end'
}

/** WAV の音の始まり。頭のない音なら 0。 */
export function dataAt(b: Uint8Array): number {
  const tag = (i: number) => String.fromCharCode(...b.subarray(i, i + 4))
  if (tag(0) !== 'RIFF') return 0
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  for (let i = 12; i + 8 <= b.length; ) {
    if (tag(i) === 'data') return i + 8
    const size = v.getUint32(i + 4, true)
    i += 8 + size + (size & 1)
  }
  return b.length
}

let current: AbortController | null = null

export function hush() {
  current?.abort()
  current = null
}

export async function speak(a: Access, text: string, onStart: () => void): Promise<Spoken> {
  hush()
  const mine = (current = new AbortController())
  const audio = sharedAudio()
  if (audio.state !== 'running') await Promise.race([audio.resume().catch(() => {}), new Promise((r) => setTimeout(r, 1_000))])
  if (audio.state !== 'running' || mine.signal.aborted) return 'none'
  const player = new Player(audio, onStart)
  const stopped = new Promise<null>((resolve) =>
    mine.signal.addEventListener('abort', () => {
      player.stop()
      resolve(null)
    }),
  )
  const read = async (): Promise<Spoken> => {
    const r = await (a.company === 'openai' ? openai : gemini)(a, text, player, mine.signal).catch(() => null)
    if (!player.began) return 'none'
    return (await player.drained()) ? (r ?? 'cap') : 'cap'
  }
  const spoken = (await Promise.race([read(), stopped])) ?? 'cap'
  if (current === mine) current = null
  return spoken
}
