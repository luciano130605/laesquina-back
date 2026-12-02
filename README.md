# La Esquina · API

API y WebSocket del sistema de pedidos por QR de **La Esquina** (Av. Belgrano 1500): menú, pedidos, caja, cocina con casillas por persona, llamador, opiniones y pago con Mercado Pago.

El front está en [`laesquina-front`](https://github.com/luciano130605/laesquina-front).

**Stack:** Node 22 · TypeScript · Express 5 · WebSocket (`ws`) · MongoDB · Zod · Vitest.

## Correrlo en tu compu

```bash
npm install
cp .env.example .env      # ya viene con MONGODB_URI=memory
npm run dev               # http://localhost:3000
```

Con `MONGODB_URI=memory` arranca con una **base en memoria**: el menú de ejemplo, dos cocineros y un usuario de prueba (**admin@laesquina.local / laesquina123**). Se guarda en `.data/dev-db.json`, así reiniciar no borra lo que cargaste; borrá ese archivo para volver a empezar. Para usar Atlas, poné la URL en `MONGODB_URI` y creá tu usuario con `npm run create-admin`.

### Probar desde el celular (VS Code dev tunnels)

Reenviá **solo el puerto 5173** (el front) y ponelo en **Public**. El front le pasa las llamadas a la API por el mismo túnel (`/api` → `localhost:3000`), así la sesión y el WebSocket andan sin configurar nada. En desarrollo la API acepta sola los orígenes de dev tunnels, ngrok, cloudflared, localhost y la red local.

Si además querés la API por su propio túnel (puerto 3000), también funciona, pero el login del panel tiene que hacerse por el túnel del front.

| Comando | Qué hace |
|---|---|
| `npm run dev` | Servidor con recarga automática |
| `npm test` | Tests de punta a punta (pedido, caja, cocina, seguridad) |
| `npm run typecheck` | Revisa los tipos |
| `npm run build` / `npm start` | Compila a `dist/` y lo corre (producción) |
| `npm run create-admin -- email "Nombre"` | Crea una cuenta del panel o le cambia la contraseña |
| `npm run seed` | Carga el menú de ejemplo si la base está vacía |
| `npm run vapid` | Genera las claves para las notificaciones push |


## Pruebas

```bash
npm test          # la suite de pruebas
npm run check     # todo lo que corre antes de cada commit (tipos y pruebas)
```

Hay un **hook de git** (husky) que corre `npm run check` antes de cada `git commit`: si algo falla, el commit no se hace. Se activa solo con `npm install`. En GitHub, el mismo control corre en cada push y en cada PR (Actions → CI).

## Estructura

```
src/
  config/env.ts        variables de entorno validadas (no arranca si falta algo)
  db/                  conexión a Mongo (+ base en memoria para localhost y tests)
  middleware/          seguridad, sesión, errores
  realtime/hub.ts      WebSocket /ws
  routes/              auth, public (cliente y llamador), admin (panel/caja/cocina), webhooks
  routes/schemas.ts    validación (Zod) de todo lo que llega del navegador
  services/            lógica: pedidos, cocina y reparto, grupos, estadísticas, Mercado Pago, push
  shared/              tipos y reglas de precio IGUALES en el front (ver abajo)
  scripts/             create-admin, seed, vapid
test/                  tests con supertest
```

## Rutas

| Ruta | Quién | Qué |
|---|---|---|
| `GET /health` | Railway | Estado (base y sockets) |
| `POST /auth/login` · `POST /auth/logout` · `GET /auth/me` | Panel | Sesión |
| `GET /public/catalog` · `GET /public/board` · `GET /public/logo` | Cliente / tele | Menú, llamador y logo |
| `POST /public/orders` · `GET /public/orders/:id` | Cliente | Crear y ver su pedido |
| `POST /public/orders/:id/{cancel,pickup,rate,push}` | Cliente | Cancelar sin pagar, "ya lo recibí", calificar, avisos |
| `POST /public/orders/:id/mercadopago` (+ `/confirm`) | Cliente | Pagar desde el celular |
| `/public/groups/...` | Cliente | Pedido de grupo |
| `/admin/catalog`, `/admin/shop`, `/admin/orders`, `/admin/cooks`, `/admin/stats`, `/admin/ratings` | Panel, caja, cocina | Requieren sesión |
| `POST /webhooks/mercadopago` | Mercado Pago | Aviso de pago |
| `WS /ws` | Todas las pantallas | Avisos en tiempo real |

## Cocina: reparto y estadísticas

- Cada persona de la cocina es una **casilla**. El dueño las carga y les cambia el nombre en Panel → Equipo.
- Cuando un pedido se cobra (en caja o por Mercado Pago), se asigna solo:
  - **Al más libre** (por defecto): a quien tenga menos sánguches pendientes; si empatan, se turnan.
  - **Fijo**: siempre a la misma persona; si no está en turno, como en "al más libre".
- Desde la cocina cualquiera puede **pasar** un pedido a otra persona. Queda registrado.
- Si alguien sale del turno, sus pedidos pasan solos a los demás. Si nadie está en turno, quedan "sin asignar".
- **Estadísticas** (`/admin/stats`): sánguches, pedidos, tiempo promedio, puntaje y pases por persona. Un pedido cuenta para quien lo tenía al marcarse listo. La calificación del cliente suma al local y a esa persona.

## Seguridad

- **Sesiones en la base**: token aleatorio en cookie `httpOnly` + `SameSite=Lax` (+ `Secure` en producción). En Mongo se guarda solo el hash. Al cerrar sesión o cambiar la contraseña, se invalidan.
- **Contraseñas** con scrypt y sal. El login no revela si un email existe y tiene límite de intentos.
- **No hay registro abierto**: las cuentas se crean con `npm run create-admin`.
- **CORS** solo para el front (`FRONT_URL`) y chequeo de `Origin` en todo cambio (anti-CSRF). El cuerpo tiene que ser JSON.
- **Validación con Zod** de cada campo (tipo, largo y rango). Lo que no se espera se descarta.
- **El precio lo calcula el servidor** con el menú actual. El navegador manda solo ids.
- **Mercado Pago**: el estado del pago se consulta siempre a la API de MP con nuestro token. Se verifica que el monto coincida y la firma del webhook (`MP_WEBHOOK_SECRET`).
- **WebSocket**: solo desde el front, máximo 40 conexiones por IP. Los avisos **no llevan datos**: cada pantalla vuelve a pedir lo suyo a la API.
- `helmet`, límites por IP (general, login y pedidos), logs sin cookies ni contraseñas, errores sin detalles internos.
- Secretos solo en variables de entorno. `.env` está en `.gitignore`.

## Deploy en Railway

1. **MongoDB Atlas**: creá un proyecto nuevo para La Esquina y su cluster. En *Network Access* agregá `0.0.0.0/0` (Railway no tiene IP fija). Copiá la URL de conexión.
2. **Railway** → *New project* → *Deploy from GitHub repo* → `laesquina-back`. `railway.json` ya define build, start y health check.
3. **Variables** (Settings → Variables):

   | Variable | Valor |
   |---|---|
   | `NODE_ENV` | `production` |
   | `MONGODB_URI` | URL de Atlas |
   | `MONGODB_DB` | `laesquina` |
   | `FRONT_URL` | `https://laesquina.lucianodelapena.com` |
   | `API_URL` | `https://api.laesquina.lucianodelapena.com` |
   | `MP_ACCESS_TOKEN` | Access Token **de prueba** del negocio |
   | `MP_WEBHOOK_SECRET` | Clave secreta del webhook (Mercado Pago → Tus integraciones → Webhooks) |
   | `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | Salida de `npm run vapid` |

4. **Dominio**: en Railway → Settings → Networking → *Custom domain* `api.laesquina.lucianodelapena.com`. Agregá en tu DNS el `CNAME` que te indica.
5. **Primer usuario** (desde tu compu, con `MONGODB_URI` de Atlas en el `.env`): `npm run seed` y `npm run create-admin -- dueño@mail.com "Nombre"`.
6. En Mercado Pago, la URL del webhook es `https://api.laesquina.lucianodelapena.com/webhooks/mercadopago` (evento *Pagos*).

> Corré **una sola réplica**: los avisos del WebSocket salen del mismo proceso. Para escalar a varias, habría que sumar Redis pub/sub.

## Código compartido

`src/shared/` (tipos, precios, horarios, tele y redes) es **igual** en el front y en el back. Si cambiás algo, copialo al otro repo:

```bash
cp -r src/shared/* ../laesquina-front/src/shared/
```
