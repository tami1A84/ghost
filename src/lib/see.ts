// AIに見せるもの（flow.see）。人・メッセージ・写真は、本人が「見せる」を押すまで渡さない。
// 「見せる」は開いているあいだだけ。いつも見せるのは、設定のスイッチで選んだときだけ。

import { APPS, type AppId } from './twig'

const slot = (me: string) => `ghost:see:${me}`

export class See {
  private always: Partial<Record<AppId, boolean>> = {}
  private now = new Set<AppId>()

  constructor(private readonly me: string) {
    try {
      const v = JSON.parse(localStorage.getItem(slot(me)) ?? '{}') as Record<string, unknown>
      for (const id of Object.keys(APPS) as AppId[]) if (typeof v[id] === 'boolean') this.always[id] = v[id]
    } catch {
      /* 読めなければ、最初の決まりに戻る */
    }
  }

  can(app: AppId): boolean {
    return this.now.has(app) || this.isAlways(app)
  }
  isAlways(app: AppId): boolean {
    return this.always[app] ?? !APPS[app].closed
  }
  once(app: AppId) {
    this.now.add(app)
  }
  set(app: AppId, on: boolean) {
    this.always[app] = on
    this.now.delete(app)
    localStorage.setItem(slot(this.me), JSON.stringify(this.always))
  }
  static forget(me: string) {
    localStorage.removeItem(slot(me))
  }
}
