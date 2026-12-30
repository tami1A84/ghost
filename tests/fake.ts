// にせのリレーと鍵。外へは何も出さない。
import type { Event, EventTemplate, Filter } from 'nostr-tools'
import { matchFilter } from 'nostr-tools'
import * as nip44 from 'nostr-tools/nip44'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Painter, Put } from '../src/lib/picture'
import type { Io } from '../src/lib/twig'

export class Person {
  readonly sk = generateSecretKey()
  readonly pk = getPublicKey(this.sk)
  event(kind: number, content: string, tags: string[][] = [], at = NOW) {
    return finalizeEvent({ kind, content, tags, created_at: at }, this.sk)
  }
  signer = {
    getPublicKey: async () => this.pk,
    nip44Encrypt: async (pk: string, t: string) => nip44.encrypt(t, nip44.getConversationKey(this.sk, pk)),
    nip44Decrypt: async (pk: string, t: string) => nip44.decrypt(t, nip44.getConversationKey(this.sk, pk)),
    signEvent: async (t: EventTemplate) => finalizeEvent(t, this.sk),
  }
}

export const NOW = Math.floor(Date.now() / 1000)

export function world(me: Person, events: Event[]) {
  const tried: string[] = []
  const sent: { relays: string[]; event: Event }[] = []
  let ok = true
  let up = true
  let warm = true
  const io: Io = {
    query: async (_: string[], f: Filter) => events.filter((e) => matchFilter(f, e)).slice(0, f.limit),
    ask: async (relays, f) => ({ events: up ? events.filter((e) => matchFilter(f, e)) : [], reached: up ? relays.length : 0, asked: relays.length }),
    publish: async (relays, event) => {
      sent.push({ relays, event })
      if (ok) events.push(event)
      return ok ? relays : []
    },
    reachable: async (r) => (tried.push(r), !r.includes('down')),
    sign: async (t) => finalizeEvent(t, me.sk),
    signer: me.signer,
    openOwn: (t) => me.signer.nip44Decrypt(me.pk, t),
    warm: () => warm,
    now: () => NOW,
  }
  return { io, sent, tried, add: (e: Event) => events.push(e), fail: () => (ok = false), offline: () => (up = false), cool: () => (warm = false) }
}

/** 絵を描くところと、画像の置き場所のにせもの。 */
export const puts: string[][] = []
const png = { bytes: new Uint8Array([1, 2, 3]), type: 'image/png' }
export const paint: Painter = { letters: async (t) => (t && t.length <= 6 ? png : null), square: async () => png, photo: async () => png }
export const put: Put = async (_, servers) => (puts.push(servers), 'https://img.example/a.png')
