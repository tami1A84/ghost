// 起動。サインインしていなければ初回の画面、していれば舞台。

import './app.css'
import { followKeyboard } from './lib/keyboard'
import { currentPubkey } from './lib/keys'
import { signinScreen } from './ui/signin'
import { stage } from './ui/stage'

const begin = (pubkey: string) => stage(pubkey, () => signinScreen(begin))

if ('serviceWorker' in navigator && import.meta.env.PROD) void navigator.serviceWorker.register('/sw.js')
followKeyboard()

const me = currentPubkey()
if (me) begin(me)
else signinScreen(begin)
