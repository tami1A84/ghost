// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('../src/lib/voice', () => ({
  audioSession: () => {},
  sharedAudio: () => ({
    createAnalyser: () => ({ frequencyBinCount: 4, getByteFrequencyData: () => {} }),
    createMediaStreamSource: () => ({ connect: () => {} }),
  }),
}))
import { READER } from '../src/lib/ai'
import { Live, liveSession, MicError, Talk, type LiveHooks } from '../src/lib/live'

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
const open = async (connect = async (_: string, __: object) => 'answer') => {
  const l = new Live(connect, hooks)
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
  expect(asked[1]).toMatchObject({ model: 'gpt-live-1.2', delegation: { type: 'client' }, store: false, wake_policy: { type: 'speech' }, idle_timeout_s: 15 })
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
  await l.release()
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
