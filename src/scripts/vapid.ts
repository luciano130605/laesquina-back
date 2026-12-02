/** Genera las claves para las notificaciones push: `npm run vapid` y pegalas en Railway. */
import { generateVAPIDKeys } from 'web-push'

const k = generateVAPIDKeys()
console.log(`VAPID_PUBLIC_KEY=${k.publicKey}`)
console.log(`VAPID_PRIVATE_KEY=${k.privateKey}`)
