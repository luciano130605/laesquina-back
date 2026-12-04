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
| `POST /cliente/code` · `POST /cliente/verify` | Cliente | Entrar o crear la cuenta con un código de 6 números que llega al mail (sin contraseña). Con `orderId`, ese pedido suma sus sellos |
| `GET/PATCH/DELETE /cliente/me` · `/cliente/push` · `POST /cliente/logout` | Cliente | Mi cuenta: sellos, premio, promos, avisos, borrar la cuenta |
| `GET/POST /public/volve/:token` | Cliente | "¿Por qué dejaste de venir?" (el link del aviso o del mail) |
| `/admin/customers`, `/admin/promos`, `/admin/winback`, `/admin/mails` | Panel | Clientes con cuenta, sellos a mano, promos (mandar por aviso y/o mail), respuestas, mails de prueba |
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
   | `SMTP_USER` / `SMTP_PASS` | mails de la cuenta del cliente (código para entrar, promos, "¿por qué dejaste de venir?") con Gmail: la cuenta y una **contraseña de aplicación**. Sin mails, en producción no se pueden crear cuentas |
   | `RESEND_API_KEY` | en vez de Gmail, [Resend](https://resend.com) (con el dominio verificado) |
   | `MAIL_FROM` | opcional: quién manda los mails (por defecto `La Esquina <SMTP_USER>`) |
   | `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | opcional: si no están, se generan solas y quedan guardadas en la base |

4. **Dominio**: en Northflank, *Domains* → agregar `lucianodelapena.com` (verificación TXT) y el subdominio `api.laesquina`, enlazado al puerto 3000. En el DNS (DonWeb), el `CNAME` que indica Northflank.
5. **Menú y cuenta**: el menú se carga con `npm run seed` (o desde el shell del servicio: `node dist/scripts/seed.js`). La cuenta de prueba se crea sola; el dueño entra con **admin@laesquina.local / admin123** y PIN **1234**, y crea su cuenta desde el panel.
6. En Mercado Pago, la URL del webhook es `https://api.laesquina.lucianodelapena.com/webhooks/mercadopago` (evento *Pagos*).

`railway.json` queda por si algún día se pasa a Railway.

## Copia de la base

Todos los días a las 03:17 (hora de Buenos Aires) la GitHub Action **Copia de la base** (`.github/workflows/backup.yml`) guarda toda la base de Atlas en un archivo cifrado y lo deja 30 días en *Actions → Copia de la base → la corrida del día → Artifacts*. Como el repo es público, el archivo está cifrado (AES-256-GCM): sin la frase no se puede leer. Si una corrida falla, GitHub te avisa por mail.

Para que ande, en GitHub → *Settings → Secrets and variables → Actions*:

| Secreto | Valor |
| --- | --- |
| `BACKUP_MONGODB_URI` | URL de Atlas de un usuario **de solo lectura** (en Atlas: *Database Access → Add new user*, rol *Read only* sobre la base `laesquina`) |
| `BACKUP_PASSPHRASE` | una frase larga (16 caracteres o más). **Guardala aparte**: sin ella las copias no se pueden abrir |

Si la base no se llama `laesquina`, agregá la variable `MONGODB_DB` en la pestaña *Variables*. Para probarla, *Actions → Copia de la base → Run workflow*.

**Volver a cargar una copia** (bajá el `.zip` del artifact y descomprimilo):

```bash
# Primero en una base nueva, para revisar que esté todo:
MONGODB_URI="url de atlas" MONGODB_DB=laesquina-prueba BACKUP_PASSPHRASE="la frase" npm run restore -- laesquina-2026-12-04.lebk
# Recién después, si hace falta, en la real (pisa lo que haya):
MONGODB_URI="url de atlas" MONGODB_DB=laesquina BACKUP_PASSPHRASE="la frase" npm run restore -- laesquina-2026-12-04.lebk --force
```

También se puede hacer una copia a mano: `npm run backup` (usa `MONGODB_URI` y `BACKUP_PASSPHRASE` del `.env`) y queda en `backup/`.

> GitHub apaga las tareas programadas de los repos públicos que pasan 60 días sin commits (avisa por mail antes). Si pasa, se vuelven a prender con un botón en *Actions*.

## Cuenta del cliente

- La **primera compra es sin cuenta**. En "¡Buen provecho!" se le ofrece crearla: mail → código de 6 números (sin contraseña). Ese pedido ya suma sus sellos.
- **Sellos**: cada sánguche cobrado suma uno (un combo, uno). Con **5**, el próximo **clásico es gratis** (si elige uno más caro, paga la diferencia). El sánguche gratis no suma. Los sellos **vencen al año**. El premio se usa desde la página (en "Tu pedido") y se puede canjear a mano en el panel.
- **Promos** solo para clientes con cuenta: el dueño las crea en Panel → Clientes → Promos y elige cuándo y por dónde mandarlas (aviso al celular, mail o los dos). El descuento se aplica solo al pedir con la cuenta.
- **"¿Por qué dejaste de venir?"**: a quien compró 3 veces o más y hace 20 días que no compra, una sola vez, por aviso; si no tiene avisos, por mail.
- **A distancia**: el QR abre `/?qr=1` (en el local). Quien entra por el link, sin escanear, pide **solo con cuenta y pagando con Mercado Pago**, y lo retira en el local (no hay envíos).
- En localhost, sin mails configurados, se entra con el código **1234** y los mails quedan en Panel → Clientes → Mails de prueba.
- Los **avisos** (push) andan sin configurar nada: si no hay claves VAPID en el entorno, se generan una vez y quedan en la base.

**Mails con Gmail**: en la cuenta de Google que va a mandar los mails, activar la verificación en 2 pasos, crear una *contraseña de aplicación* (Cuenta de Google → Seguridad → Contraseñas de aplicaciones) y cargar en Northflank `SMTP_USER` (el Gmail) y `SMTP_PASS` (esa contraseña de 16 letras).

## Código compartido

`src/shared/` (tipos, precios, horarios, tele y redes) es **igual** en el front y en el back. Si cambiás algo, copialo al otro repo:

```bash
cp -r src/shared/* ../laesquina-front/src/shared/
```
