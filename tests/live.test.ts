// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const sounding = vi.hoisted(() => ({ on: false }))
vi.mock('../src/lib/voice', () => ({
  audioSession: () => {},
  sharedAudio: () => ({
    createAnalyser: () => ({ fftSize: 0, frequencyBinCount: 4, getByteFrequencyData: () => {}, getFloatTimeDomainData: (w: Float32Array) => w.fill(sounding.on ? 0.1 : 0) }),
    createMediaStreamSource: () => ({ connect: () => {} }),
  }),
}))
const early = vi.hoisted(() => ({ made: null as any }))
vi.mock('../src/lib/early', () => ({ early: async () => early.made }))
import { READER } from '../src/lib/ai'
import { Live, liveSession, MicError, pieces, Talk, type LiveHooks } from '../src/lib/live'

class Track extends EventTarget {
  live = true
  stop() {
    this.live = false
  }
}
let track: Track
let pc: Peer
class Channel extends EventTarget {
  readyState = 'open'
  sent: any[] = []
  send(s: string) {
    this.sent.push(JSON.parse(s))
  }
}
class Peer extends EventTarget {
  iceGatheringState = 'complete'
  connectionState = 'new'
  localDescription: { sdp: string } | null = null
  channel = new Channel()
  given: unknown = undefined
  closed = false
  constructor() {
    super()
    pc = this
  }
  addTrack(t: unknown) {
    this.given = t
    return { replaceTrack: async (x: unknown) => void (this.given = x) }
  }
  createDataChannel(name: string) {
    expect(name).toBe('oai-events')
    return this.channel
  }
  createOffer = async () => ({ sdp: 'offer' })
  setLocalDescription = async (d: { sdp: string }) => void (this.localDescription = d)
  setRemoteDescription = async (d: { sdp: string }) => {
    expect(d.sdp).toBe('answer')
    setTimeout(() => say({ type: 'session.started', session: { id: 'live_1' } }), 0)
  }
  close() {
    this.closed = true
  }
}
let n = 0
const say = (e: object) => pc.channel.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ event_id: `s${++n}`, ...e }) }))
const words = (who: 'input' | 'output', delta: string, start_ms: number, end_ms: number) => say({ type: `session.${who}_transcript.delta`, delta, start_ms, end_ms })
const task = (id: string, offset_ms: number) => say({ type: 'session.delegation.created', offset_ms, delegation: { id, type: 'delegation', target: 'client' } })
const got: { asked: [string, string][]; ended: string[]; heard: string; said: string; busy: boolean } = { asked: [], ended: [], heard: '', said: '', busy: false }
const hooks: LiveHooks = {
  heard: (t) => (got.heard += t),
  said: (t) => (got.said += t),
  asked: (id, t) => got.asked.push([id, t]),
  sound: () => {},
  busy: () => got.busy,
  ended: (w) => got.ended.push(w),
}
let mic: () => Promise<unknown>
beforeEach(() => {
  sounding.on = false
  vi.useFakeTimers()
  Object.assign(got, { asked: [], ended: [], heard: '', said: '', busy: false })
  track = new Track()
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  mic = async () => stream
  vi.stubGlobal('RTCPeerConnection', Peer)
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => mic() } })
  vi.stubGlobal('Audio', class { muted = false; srcObject = null; play = async () => {}; pause() {} })
})
afterEach(() => (vi.useRealTimers(), vi.unstubAllGlobals()))
const open = async (connect = async (_: string, __: object) => 'answer', keepEarly = false) => {
  const l = new Live(connect, hooks, keepEarly)
  const p = l.start()
  p.catch(() => {})
  await vi.advanceTimersByTimeAsync(10)
  await p
  return l
}
const sent = (type: string) => pc.channel.sent.filter((e) => e.type === type)

it('始め方：声のモデルには道具を渡さず、記録を残さず、待ち受けに入る', async () => {
  let asked: any
  await open(async (sdp, session) => ((asked = [sdp, session]), 'answer'))
  expect(asked[0]).toBe('offer')
  expect(asked[1]).toMatchObject({ model: 'gpt-live-1.2', delegation: { type: 'client' }, store: false, wake_policy: { type: 'speech' }, idle_timeout_s: 60 })
  // 会話と確認の読み上げは、同じ声
  expect(asked[1].audio.output.voice).toBe(READER.audio.output.voice)
  expect(JSON.stringify(liveSession())).not.toContain('tools')
  // HTTP で始まっているので、session.start は送らない
  expect(sent('session.start')).toEqual([])
})
it('任された時点までの会話を渡し、結果をその番号で返す', async () => {
  const l = await open()
  words('input', 'あしたの', 0, 300)
  words('input', '予定は？', 300, 700)
  task('d1', 700)
  await vi.advanceTimersByTimeAsync(200)
  expect(got.asked).toEqual([['d1', 'あしたの予定は？']])
  l.tell('d1', '10時に歯医者です。')
  expect(sent('session.commentary.append')[0]).toMatchObject({ delegation_id: 'd1', content: '10時に歯医者です。' })
})
it('字幕が遅れて届いても待つ。同じ知らせは二度受けない。ことばがなければ聞き直してもらう', async () => {
  await open()
  task('d1', 900)
  await vi.advanceTimersByTimeAsync(300)
  words('input', '投稿して', 200, 900)
  await vi.advanceTimersByTimeAsync(300)
  expect(got.asked).toEqual([['d1', '投稿して']])
  pc.channel.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'session.input_transcript.delta', event_id: `s${n}`, delta: 'x' }) }))
  expect(got.heard).toBe('投稿して')
  task('d2', 1500)
  await vi.advanceTimersByTimeAsync(2000)
  expect(got.asked).toHaveLength(1)
  expect(sent('session.commentary.append').at(-1)).toMatchObject({ delegation_id: 'd2' })
})
it('古い番号で断られた結果は、番号なしで言い直してもらう', async () => {
  const l = await open()
  l.tell('d1', '送りました。')
  const { event_id } = sent('session.commentary.append')[0]
  say({ type: 'error', error: { code: 'invalid_delegation', client_event_id: event_id } })
  say({ type: 'error', error: { code: 'invalid_delegation', client_event_id: event_id } })
  expect(sent('session.commentary.append').slice(1)).toMatchObject([{ delegation_id: null, content: '送りました。' }])
})
it('確認のあいだは、マイクを渡さず、声も鳴らさず、字幕にも出さない。マイク自体は開けておく', async () => {
  const l = await open()
  expect(pc.given).toBe(track)
  await l.hold()
  expect(pc.given).toBeNull()
  expect(track.live).toBe(true)
  expect(sent('session.input_audio.mute')).toHaveLength(1)
  expect((l as any).out.muted).toBe(true)
  words('output', 'はい', 0, 100)
  expect(got.said).toBe('')
  const back = l.release()
  await vi.advanceTimersByTimeAsync(600)
  await back
  expect(pc.given).toBe(track)
  expect((l as any).out.muted).toBe(false)
})
it('黙っていれば45秒で、長くても10分で終える。働いているあいだは終えない', async () => {
  await open()
  got.busy = true
  await vi.advanceTimersByTimeAsync(60_000)
  expect(got.ended).toEqual([])
  got.busy = false
  await vi.advanceTimersByTimeAsync(47_000)
  expect(got.ended).toEqual(['quiet'])
  expect(track.live).toBe(false)
  await open()
  for (let i = 0; i < 62; i++) {
    words('input', 'あ', i, i + 1)
    await vi.advanceTimersByTimeAsync(10_000)
  }
  expect(got.ended).toEqual(['quiet', 'long'])
})
it('終えるとマイクをすぐ止め、終わりの知らせを待って切る。来なくても5秒で切る', async () => {
  const a = await open()
  a.end()
  expect(track.live).toBe(false)
  expect(sent('session.close')).toHaveLength(1)
  expect(pc.closed).toBe(false)
  say({ type: 'session.closed', reason: 'close_requested', usage: { seconds: 15 } })
  await vi.advanceTimersByTimeAsync(1)
  expect(pc.closed).toBe(true)
  const b = await open()
  b.end()
  await vi.advanceTimersByTimeAsync(5_001)
  expect(pc.closed).toBe(true)
  expect(got.ended).toEqual(['end', 'end'])
})
it('始められなければ、マイクを止めて知らせる', async () => {
  await expect(open(async () => { throw new Error('403') })).rejects.toThrow('403')
  expect(track.live).toBe(false)
  mic = async () => { throw new Error('NotAllowedError') }
  await expect(open()).rejects.toBeInstanceOf(MicError)
  expect(got.ended).toEqual([])
})
it('つなぐ途中でやめると、つながったあとも残らない', async () => {
  let answer!: (s: string) => void
  const l = new Live(() => new Promise((r) => (answer = r)), hooks)
  const p = l.start()
  p.catch(() => {})
  await vi.advanceTimersByTimeAsync(10)
  l.end()
  answer('answer')
  await expect(p).rejects.toMatchObject({ name: 'AbortError' })
  expect([track.live, pc.closed]).toEqual([false, true])
})
/** 確認を読んでもらう。渡した文が届いたところまで進める */
const reciting = async (text: string) => {
  const l = await open()
  pc.dispatchEvent(Object.assign(new Event('track'), { streams: [{}] }))
  await l.hold()
  const r = { began: 0, spoken: undefined as string | undefined, l, out: (l as any).out }
  void l.recite(text, () => r.began++).then((s) => (r.spoken = s))
  await vi.advanceTimersByTimeAsync(2_600)
  const ask = sent('session.instructions.append').at(-1)
  if (ask) say({ type: 'session.instructions.appended', client_event_id: ask.event_id, start_ms: 5_000, end_ms: 5_000 })
  return r
}
const go = (ms: number) => vi.advanceTimersByTimeAsync(ms)

it('確認の文を、会話と同じ声でそのまま読んでもらう。鳴り終わるまで「読めた」にしない', async () => {
  const r = await reciting('ポストに投稿。やあ<b>。投稿しますか？')
  const ask = sent('session.instructions.append')[0]
  expect(ask.delegation_id).toBeNull()
  expect(ask.content).toContain('<say>ポストに投稿。やあ＜b＞。投稿しますか？</say>')
  expect(r.out.muted).toBe(false)
  // 前の話の残りは数えない
  words('output', '見てみます', 4_000, 4_900)
  // 字幕がぜんぶ先に届いても、声がまだ鳴っている
  sounding.on = true
  words('output', 'ポストに投稿。やあb。', 5_100, 7_000)
  words('output', '投稿しますか？', 7_000, 9_000)
  await go(1_500)
  expect(r).toMatchObject({ began: 1, spoken: undefined })
  // 文の切れ目で少し黙っても、字幕の長さより短ければ終わりとみなさない
  sounding.on = false
  await go(1_000)
  expect(r.spoken).toBeUndefined()
  sounding.on = true
  await go(1_500)
  sounding.on = false
  await go(900)
  expect(r.spoken).toBe('end')
  expect(r.out.muted).toBe(true)
  expect(got.said).toBe('')
})
it('言い換えた、足した、途中で黙った、声が出ない、断られたは、「読めた」にしない', async () => {
  const cases: [string | null, boolean, string][] = [
    ['やあ。投稿していいですか？', true, 'off'],
    ['はい、読みますね。やあ。投稿しますか？', true, 'off'],
    ['やあ。', true, 'off'],
    ['やあ。投稿しますか？お答えください。', true, 'off'],
    ['やあ。投稿しますか？', false, 'cap'],
    [null, false, 'none'],
  ]
  for (const [heard, loud, want] of cases) {
    const r = await reciting('やあ。投稿しますか？')
    if (heard) words('output', heard, 5_100, 6_000)
    sounding.on = loud
    await go(1_000)
    sounding.on = false
    await go(6_000)
    expect([heard, r.spoken]).toEqual([heard, want])
    r.l.end()
    await go(6_000)
  }
  const r = await reciting('やあ')
  say({ type: 'error', error: { client_event_id: sent('session.instructions.append')[0].event_id } })
  await go(100)
  expect(r.spoken).toBe('none')
})
it('読んでいる途中で止めると、すぐ黙り、「読めた」にしない。確認が終わると声を戻す', async () => {
  const r = await reciting('やあ。投稿しますか？')
  sounding.on = true
  words('output', 'やあ。投稿しますか？', 5_100, 6_000)
  await go(200)
  r.l.quiet()
  expect(r.out.muted).toBe(true)
  await go(100)
  expect(r.spoken).toBe('cap')
  sounding.on = false
  void r.l.release()
  await go(1_000)
  expect([r.out.muted, r.l.held]).toEqual([false, false])
})
it('確認の外と、待ち受けのあいだは、読ませない', async () => {
  const l = await open()
  expect(await l.recite('やあ', () => {})).toBe('none')
  await l.hold()
  say({ type: 'session.paused' })
  expect(await l.recite('やあ', () => {})).toBe('none')
  expect(sent('session.instructions.append')).toEqual([])
})
it('長い文は、文の切れ目で分けて読む', () => {
  expect(pieces('あ。い。う。', 4)).toEqual(['あ。い。', 'う。'])
  expect(pieces('ああああああ。い', 4)).toEqual(['ああああ', 'ああ。い'])
  const long = 'きょうは晴れです。'.repeat(80)
  expect(pieces(long).join('')).toBe(long)
  expect(Math.max(...pieces(long).map((s) => s.length))).toBeLessThanOrEqual(250)
})
it('会話の書き起こし', () => {
  const t = new Talk()
  t.push('ai', 'やあ。', 0, 100)
  expect(t.take(100)).toBeNull()
  t.push('you', 'ユイに', 200, 300)
  t.push('you', '送って', 300, 400)
  t.push('you', 'あと', 900, 1000)
  expect(t.take(400)).toBe('ゴースト：やあ。\n本人：ユイに送って')
  expect(t.take(1000)).toBe('あと')
  expect(t.take(1000)).toBeNull()
})
it('隅の小窓：つながる前のことばを取っておき、つながったら渡す。確認のあいだのことばは渡さない', async () => {
  const calls: string[] = []
  const kept = { made: 'early' }
  early.made = { track: kept, open: () => calls.push('open'), clear: () => calls.push('clear'), close: () => calls.push('close') }
  hooks.ready = () => calls.push('ready')
  try {
    const l = await open(async () => (calls.push('connect'), 'answer'), true)
    expect(calls).toEqual(['ready', 'connect', 'open'])
    expect(pc.given).toBe(kept)
    // 確認の聞き取りは、いつもどおり元のマイク
    expect(l.stream!.getAudioTracks()[0]).toBe(track)
    await l.hold()
    expect(pc.given).toBeNull()
    const back = l.release()
    await vi.advanceTimersByTimeAsync(600)
    await back
    expect(calls.at(-1)).toBe('clear')
    expect(pc.given).toBe(kept)
    l.end()
    expect(calls).toContain('close')
    // 用意できなければ、いつものマイクをそのまま渡す
    early.made = null
    calls.length = 0
    await open(undefined, true)
    expect(pc.given).toBe(track)
    expect(calls).toEqual([])
  } finally {
    delete hooks.ready
  }
})
