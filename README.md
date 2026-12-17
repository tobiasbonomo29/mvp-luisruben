# Bot Arrecifes — MVP

Asistente virtual para vecinos de Arrecifes (estilo "Boti"): farmacias de turno, bancos, salud, telemedicina, turnos médicos, reclamos, trámites y emergencias.

## Cómo correrlo

Requiere Node 20 o superior. No hay que instalar dependencias.

```bash
cp .env.example .env      # pegá tu GROQ_API_KEY (gratis en https://console.groq.com/keys)
npm start                 # http://localhost:3000
```

- Chat para vecinos: `http://localhost:3000`
- Panel del municipio: `http://localhost:3000/admin.html` (clave = `ADMIN_TOKEN` del `.env`)

Sin `GROQ_API_KEY` el bot funciona igual en **modo básico** (responde por palabras clave). Si Groq falla o llega al límite del plan gratis, el bot también usa ese modo.

## Deploy en Vercel

```bash
vercel login                                  # una sola vez
vercel env add GROQ_API_KEY production        # pegar la key de Groq
vercel env add ADMIN_TOKEN production         # clave del panel (¡no dejar la de ejemplo!)
vercel --prod
```

`public/` se sirve como sitio estático y `api/index.js` atiende todas las rutas `/api/*`, según [vercel.json](vercel.json).

> En Vercel, lo que se guarda desde el panel y los turnos/reclamos van a `/tmp`, que es **temporal**: alcanza para mostrar la demo, pero se pierde al rato. En producción eso va a una base de datos (Postgres).

## Cómo funciona

| Pieza | Archivo |
|---|---|
| Lógica del bot + IA (Groq, modelo `openai/gpt-oss-120b`) | `lib/core.js` |
| Servidor local / función de Vercel | `dev.js` / `api/index.js` |
| Información de la ciudad (lo que edita el municipio) | `data/servicios.json` |
| Turnos y reclamos que carga el bot | `data/solicitudes.json` (se crea solo) |
| Chat web (estilo WhatsApp) | `public/index.html` |
| Panel admin | `public/admin.html` |

- Toda la info de `servicios.json` va como contexto al modelo, con la instrucción de **no inventar** datos.
- La **farmacia de turno** se calcula sola cada día a partir de la rotación (`farmacias.turnos`).
- Para **turnos y reclamos**, el modelo pide los datos que faltan y llama a la herramienta `registrar_solicitud`, que guarda el pedido con un número (T-0001, R-0001…). Aparece en el panel admin.
- Los cambios en el panel se aplican al instante, sin reiniciar.

> ⚠️ Los datos de `servicios.json` son **de ejemplo**. Hay que reemplazarlos con la información real que pase el municipio.

## Próximos pasos (después del MVP)

1. Conectar a **WhatsApp Business Cloud API** (el canal donde está la gente).
2. Base de datos real (Postgres) y panel con formularios en vez de JSON.
3. Integrar la agenda real de turnos del hospital/CAPS y la plataforma de telemedicina.
4. Notificaciones al vecino (turno confirmado, reclamo resuelto).
5. Métricas: consultas por tema, horarios pico, reclamos por barrio.
