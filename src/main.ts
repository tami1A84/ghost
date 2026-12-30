// 起動。サインインしていなければ初回の画面、していれば舞台。

import './app.css'
import './desktop.css'
import './corner.css'
import { isCorner, showCorner } from './lib/corner'
import { deskMode, onDeskChange } from './lib/desk'
import { followKeyboard } from './lib/keyboard'
import { currentPubkey } from './lib/keys'
import { watchOtherTabs } from './lib/other-tab'
import { followSigner } from './ui/other-signin'
import { signinScreen } from './ui/signin'
import { stage } from './ui/stage'

const begin = (pubkey: string) => stage(pubkey, () => signinScreen(begin))

if ('serviceWorker' in navigator && import.meta.env.PROD) void navigator.serviceWorker.register('/sw.js')
followKeyboard()
followSigner()
watchOtherTabs(currentPubkey)

// 舞台は、パソコンでも1枚のまま（foundation.desktop）。幅のあるウインドウでだけ、シートを中央に出し、字と部品を小さくする。
// もっと広いウインドウ（three）では、線を横に寝かせる（desktop.css、wave.ts）
const arrange = () => {
  const root = document.documentElement
  const mode = deskMode()
  if (mode === 'one') delete root.dataset.desk
  else root.dataset.desk = mode
}
arrange()
onDeskChange(arrange)

// 隅の小窓（corner.ts）。サインインの画面は、画面での操作として知らせる。舞台に入ると、舞台が知らせる
if (isCorner()) showCorner('open')
const me = currentPubkey()
if (me) begin(me)
else signinScreen(begin)
