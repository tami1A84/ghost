// GPT-Live につながるまでの1〜2秒に話したことを、落とさずに渡す（flow.voice）。隅の小窓だけで使う。
// 「ねえねえ」と呼んですぐ用件を言うと、つながる前に話し始めることになるため。
// ためるのはマイクを開いてから、このページの中だけ。音を扱うのは public/early.js（別の処理で動くので、別のファイル）。

export interface Early {
  /** ためた分から順に出てくるマイク。GPT-Live にはこれを渡す */
  track: MediaStreamTrack
  /** つながった。ためた分を出し始める */
  open(): void
  /** まだ渡していない分を捨てる。確認の返事が、あとから GPT-Live に届かないように */
  clear(): void
  close(): void
}

/** 用意できなければ null。そのときは、いつものマイクをそのまま渡す。 */
export async function early(audio: AudioContext, stream: MediaStream): Promise<Early | null> {
  try {
    if (audio.state !== 'running') await Promise.race([audio.resume(), new Promise((r) => setTimeout(r, 300))])
    if (audio.state !== 'running') return null
    await audio.audioWorklet.addModule('/early.js')
    const source = audio.createMediaStreamSource(stream)
    const node = new AudioWorkletNode(audio, 'early', { channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1] })
    const out = audio.createMediaStreamDestination()
    source.connect(node).connect(out)
    const track = out.stream.getAudioTracks()[0]!
    return {
      track,
      open: () => node.port.postMessage('open'),
      clear: () => node.port.postMessage('clear'),
      close: () => {
        node.port.postMessage('clear')
        source.disconnect()
        node.disconnect()
        track.stop()
      },
    }
  } catch {
    return null
  }
}
