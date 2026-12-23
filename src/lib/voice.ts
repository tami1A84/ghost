// 声（flow.voice）。聞くのは録音、話すのは端末の読み上げ。Gemini のとき、確認のとき、GPT-Live につながらないときに使う。
// Safari の聞き取り（SpeechRecognition）は使わない：音を鳴らしたあと黙ることがある（WebKit 321436）。

const RATE = 16_000
const MAX_MS = 30_000
const WAIT_MS = 8_000
/** 話し終えたとみなす静けさ */
const QUIET_MS = 1_300

export interface Listening {
  /** 話し終えると、16kHz の WAV。声がなければ null。 */
  done: Promise<Blob | null>
  stop(): void
  cancel(): void
}

/** 声の始まりと終わりを、大きさだけで見分ける。まわりの音の大きさに合わせて境目を動かす。 */
export class Turn {
  private floor = 0.01
  private spokeAt = 0
  private loud = 0
  constructor(private readonly began: number) {}
  /** rms（0〜1）を渡す。'end' は話し終えた、'none' は何も聞こえなかった。 */
  hear(rms: number, now: number): 'go' | 'end' | 'none' {
    const speaking = rms > Math.max(0.012, this.floor * 2.6)
    if (speaking) {
      if (++this.loud >= 3) this.spokeAt = now
    } else {
      this.loud = 0
      this.floor += (rms - this.floor) * 0.06
    }
    if (now - this.began > MAX_MS) return this.spokeAt ? 'end' : 'none'
    if (this.spokeAt) return now - this.spokeAt > QUIET_MS ? 'end' : 'go'
    return now - this.began > WAIT_MS ? 'none' : 'go'
  }
  get heard() {
    return this.spokeAt > 0
  }
}

type Session = { type: string }
export const audioSession = (type: 'play-and-record' | 'playback') => {
  const s = (navigator as Navigator & { audioSession?: Session }).audioSession
  if (s) s.type = type
}

let ctx: AudioContext | null = null
export const sharedAudio = () => (ctx ??= new AudioContext())

/** 押した処理の中で呼ぶ。Safari は、押したときにだけ音を出す・聞く用意ができる。 */
export function wakeAudio() {
  ctx ??= new AudioContext()
  if (ctx.state !== 'running') void ctx.resume().catch(() => {})
  const S = globalThis.speechSynthesis
  if (S && !primed) {
    primed = true
    S.speak(new SpeechSynthesisUtterance(''))
  }
}
let primed = false

/** 聞く。onSound には波形のための周波数の並びを渡す。マイクが許されなければ投げる。open は、もう開いているマイク（止めずに残す）。 */
export async function listen(onSound: (freq: Uint8Array) => void, open?: MediaStream | null): Promise<Listening> {
  audioSession('play-and-record')
  const stream = open ?? await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  })
  const audio = sharedAudio()
  if (audio.state !== 'running') await audio.resume().catch(() => {})
  const source = audio.createMediaStreamSource(stream)
  const analyser = audio.createAnalyser()
  analyser.fftSize = 1024
  analyser.smoothingTimeConstant = 0.6
  source.connect(analyser)
  const recorder = new MediaRecorder(stream)
  const chunks: Blob[] = []
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data)

  const time = new Float32Array(analyser.fftSize)
  const freq = new Uint8Array(analyser.frequencyBinCount)
  const turn = new Turn(performance.now())
  let finish: 'end' | 'none' | 'cancel' | null = null
  const end = (how: 'end' | 'none' | 'cancel') => {
    if (finish) return
    finish = how
    clearInterval(timer)
    source.disconnect()
    if (recorder.state !== 'inactive') recorder.stop()
  }
  const timer = setInterval(() => {
    analyser.getByteFrequencyData(freq)
    onSound(freq)
    analyser.getFloatTimeDomainData(time)
    let sum = 0
    for (const v of time) sum += v * v
    const r = turn.hear(Math.sqrt(sum / time.length), performance.now())
    if (r !== 'go') end(r)
  }, 50)

  const track = stream.getAudioTracks()[0]!
  const cut = () => end(turn.heard ? 'end' : 'cancel')

  const done = new Promise<Blob | null>((resolve, reject) => {
    recorder.onstop = async () => {
      track.removeEventListener('ended', cut)
      if (!open) {
        stream.getTracks().forEach((t) => t.stop())
        audioSession('playback')
      }
      if (finish !== 'end') return resolve(null)
      try {
        resolve(await toWav(new Blob(chunks, { type: recorder.mimeType }), audio))
      } catch (e) {
        reject(e)
      }
    }
    recorder.onerror = () => {
      end('cancel')
      reject(new Error('recorder'))
    }
  })
  track.addEventListener('ended', cut)
  recorder.start()
  return { done, stop: () => end(turn.heard ? 'end' : 'none'), cancel: () => end('cancel') }
}

async function toWav(recorded: Blob, audio: AudioContext): Promise<Blob> {
  const decoded = await audio.decodeAudioData(await recorded.arrayBuffer())
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * RATE)), RATE)
  const node = off.createBufferSource()
  node.buffer = decoded
  node.connect(off.destination)
  node.start()
  return wav((await off.startRendering()).getChannelData(0), RATE)
}

/** 16ビット・モノラルの WAV。 */
export function wav(samples: Float32Array, rate: number): Blob {
  const v = new DataView(new ArrayBuffer(44 + samples.length * 2))
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF')
  v.setUint32(4, 36 + samples.length * 2, true)
  text(8, 'WAVEfmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, rate, true)
  v.setUint32(28, rate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  text(36, 'data')
  v.setUint32(40, samples.length * 2, true)
  samples.forEach((s, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true))
  return new Blob([v.buffer as ArrayBuffer], { type: 'audio/wav' })
}

export function hush() {
  globalThis.speechSynthesis?.cancel()
}

/** 'end' は最後まで読めた。'cap' は終わりの知らせが来なかった。'none' は声が出なかった。 */
export type Spoken = 'end' | 'cap' | 'none'

/** 読み上げる。終わりの知らせが来ない端末のために、長さから上限を置く。 */
export function speak(text: string, onStart: () => void): Promise<Spoken> {
  return new Promise((resolve) => {
    const S = globalThis.speechSynthesis
    if (!S || typeof SpeechSynthesisUtterance === 'undefined') return resolve('none')
    const u = new SpeechSynthesisUtterance(text)
    u.lang = 'ja-JP'
    const voice = S.getVoices().find((v) => /^ja/i.test(v.lang))
    if (voice) u.voice = voice
    let began = false
    const finish = (how: Spoken) => {
      clearTimeout(silent)
      clearTimeout(cap)
      resolve(how)
    }
    const silent = setTimeout(() => {
      if (began) return
      S.cancel()
      finish('none')
    }, 2_500)
    const cap = setTimeout(() => finish('cap'), 4_000 + text.length * 400)
    u.onstart = () => {
      began = true
      onStart()
    }
    u.onend = () => finish(began ? 'end' : 'none')
    u.onerror = () => finish(began ? 'cap' : 'none')
    S.speak(u)
  })
}
