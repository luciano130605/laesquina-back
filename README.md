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

Con `MONGODB_URI=memory` arranca con una **base en memoria**: el menú de ejemplo y dos cocineros. Se guarda en `.data/dev-db.json`, así reiniciar no borra lo que cargaste; borrá ese archivo para volver a empezar.

## Primer uso: modo prueba, cuenta y PIN

| Qué | Dato |
|---|---|
| Cuenta de prueba | **admin@laesquina.local** / **admin123** |
| PIN del panel y de la caja (modo prueba) | **1234** |

1. **Modo prueba.** Si la base no tiene ninguna cuenta (base nueva, o después de *Vaciar para entregar*), se crea sola la cuenta de prueba. Con ella se recorre todo (panel, caja y cocina), pero:
   - el local figura **cerrado** y no toma pedidos (ni para ahora ni para más tarde),
   - **no hay QR**,
   - cualquier cambio (guardar, cobrar, abrir el local…) abre **"Creá tu cuenta"**.
2. **Crear la cuenta.** Se eligen el correo, la contraseña (mínimo 10 caracteres) y **los dos PIN** (4 números): uno para el **panel** y otro para la **caja**. Al crearla se cierra la sesión, se vuelve al login con el correo puesto y desde ahí el local se puede abrir. El 1234 deja de servir.
3. **PIN.** El panel (`/admin`) y la caja (`/caja`) piden su PIN para entrar; la cocina no. En **Panel → Local → PIN del panel y la caja** se elige cuándo se vuelve a pedir en cada dispositivo:
   - **Cada vez que abre el local** (por defecto): con horario automático, a la hora de apertura; a mano, cuando se toca "Abrir".
   - **Cada cierto tiempo**: 15 o 30 minutos, 1, 2, 4 u 8 horas.
   - **Todos los días a una hora** (por ejemplo, 09:00).
   - **Nunca**: solo la primera vez en ese dispositivo.

   Ahí mismo se cambian los PIN. Cuando cambian, todos los dispositivos los vuelven a pedir.
4. **Vaciar para entregar** (Panel → Local): borra pedidos, opiniones y todas las cuentas, vuelve a la cuenta de prueba y los PIN vuelven a 1234. Opcional: también el equipo y el menú.

Nombre, dirección, logo y color del local son fijos (La Esquina · Av. Belgrano 1500 · #e8b04b): el panel no los cambia.

La cuenta de prueba se puede cambiar con `FIRST_ADMIN_EMAIL` / `FIRST_ADMIN_PASSWORD`. `npm run create-admin` sirve para crear más cuentas o resetear una contraseña desde la consola.

### Probar desde el celular (VS Code dev tunnels)

Reenviá **solo el puerto 5173** (el front) y ponelo en **Public**. El front le pasa las llamadas a la API por el mismo túnel (`/api` → `localhost:3000`), así la sesión y el WebSocket andan sin configurar nada. En desarrollo la API acepta sola los orígenes de dev tunnels, ngrok, cloudflared, localhost y la red local.

Si además querés la API por su propio túnel (puerto 3000), también funciona, pero el login del panel tiene que hacerse por el túnel del front.

| Comando | Qué hace |
|---|---|
| `npm run dev` | Servidor con recarga automática |
| `npm test` | Tests de punta a punta (pedido, caja, cocina, seguridad) |
| `npm run typecheck` | Revisa los tipos |
| `npm run build` / `npm start` | Compila a `dist/` y lo corre (producción) |
| `npm run create-admin -- email "Nombre"` | Crea una cuenta del panel o le cambia la contraseña (`--demo` = cuenta de prueba) |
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
| `GET /health` | Northflank | Estado (base y sockets) |
| `POST /auth/login` · `POST /auth/logout` · `GET /auth/me` | Panel | Sesión (`demo: true` = cuenta de prueba) |
| `POST /auth/credentials` | Panel | Crear la cuenta real desde la de prueba (correo, contraseña y PIN) o cambiar correo y contraseña |
| `POST /auth/pin` | Panel, caja | Comprobar el PIN (`area`: `admin` o `caja`) |
| `GET /public/catalog` · `GET /public/board` | Cliente / tele | Menú y llamador |
| `POST /public/orders` · `GET /public/orders/:id` | Cliente | Crear y ver su pedido |
| `POST /public/orders/:id/{cancel,pickup,rate,push}` | Cliente | Cancelar sin pagar, "ya lo recibí", calificar, avisos |
| `POST /public/orders/:id/mercadopago` (+ `/confirm`) | Cliente | Pagar desde el celular |
| `/public/groups/...` | Cliente | Pedido de grupo |
| `/admin/catalog`, `/admin/shop`, `/admin/orders`, `/admin/cooks`, `/admin/stats`, `/admin/ratings` | Panel, caja, cocina | Requieren sesión. La cuenta de prueba solo puede leer (`403` con `code: "demo"`) |
| `PUT /admin/pins` | Panel | Cambiar el PIN del panel y/o de la caja |
| `POST /admin/reset` | Panel | Vaciar para entregar (pide contraseña y `VACIAR`) |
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
- **No hay registro abierto**: la cuenta real se crea desde la cuenta de prueba (o con `npm run create-admin`).
- **Cuenta de prueba**: solo lectura; el servidor rechaza cualquier cambio y no toma pedidos mientras no exista la cuenta real.
- **PIN** del panel y la caja guardados con hash (scrypt), con límite de intentos. Mientras no se elijan, son 1234.
- **CORS** solo para el front (`FRONT_URL`) y chequeo de `Origin` en todo cambio (anti-CSRF). El cuerpo tiene que ser JSON.
- **Validación con Zod** de cada campo (tipo, largo y rango). Lo que no se espera se descarta.
- **El precio lo calcula el servidor** con el menú actual. El navegador manda solo ids.
- **Mercado Pago**: el estado del pago se consulta siempre a la API de MP con nuestro token. Se verifica que el monto coincida y la firma del webhook (`MP_WEBHOOK_SECRET`).
- **WebSocket**: solo desde el front, máximo 40 conexiones por IP. Los avisos **no llevan datos**: cada pantalla vuelve a pedir lo suyo a la API.
- `helmet`, límites por IP (general, login y pedidos), logs sin cookies ni contraseñas, errores sin detalles internos.
- Secretos solo en variables de entorno. `.env` está en `.gitignore`.

## Deploy en Northflank

La API corre en **Northflank** (plan Sandbox, gratis y siempre encendido) con el `Dockerfile` del repo. Cada push a `main` que pasa el CI se despliega solo.

1. **MongoDB Atlas**: proyecto `laesquina`, cluster gratis en São Paulo, usuario `laesquina-api` y acceso de red `0.0.0.0/0` (Northflank no tiene IP fija).
2. **Northflank** → *Create service* → *Combined service* → repo `laesquina-back`, rama `main`, build con **Dockerfile**. Puerto `3000` (HTTP, público). Health check: `GET /health`.
3. **Variables** (Environment → Runtime variables):

   | Variable | Valor |
   | --- | --- |
   | `NODE_ENV` | `production` |
   | `MONGODB_URI` | URL de Atlas (con la contraseña) |
   | `MONGODB_DB` | `laesquina` |
   | `FRONT_URL` | `https://laesquina.lucianodelapena.com` |
   | `API_URL` | `https://api.laesquina.lucianodelapena.com` |
   | `MP_ACCESS_TOKEN` / `MP_WEBHOOK_SECRET` | credenciales de prueba de Mercado Pago (opcional) |
   | `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | `npm run vapid` (opcional, para las notificaciones) |

4. **Dominio**: en Northflank, *Domains* → agregar `lucianodelapena.com` (verificación TXT) y el subdominio `api.laesquina`, enlazado al puerto 3000. En el DNS (DonWeb), el `CNAME` que indica Northflank.
5. **Menú y cuenta**: el menú se carga con `npm run seed` (o desde el shell del servicio: `node dist/scripts/seed.js`). La cuenta de prueba se crea sola; el dueño entra con **admin@laesquina.local / admin123** y PIN **1234**, y crea su cuenta desde el panel.
6. En Mercado Pago, la URL del webhook es `https://api.laesquina.lucianodelapena.com/webhooks/mercadopago` (evento *Pagos*).

`railway.json` queda por si algún día se pasa a Railway.

## Código compartido

`src/shared/` (tipos, precios, horarios, tele y redes) es **igual** en el front y en el back. Si cambiás algo, copialo al otro repo:

```bash
cp -r src/shared/* ../laesquina-front/src/shared/
```
