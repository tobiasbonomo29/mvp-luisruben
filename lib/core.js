// Lógica del bot, compartida por el servidor local (dev.js) y Vercel (api/index.js).
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import seed from '../data/servicios.json' with { type: 'json' };

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
loadEnv(path.join(ROOT, '.env'));

const GROQ_API_KEY = process.env.GROQ_API_KEY || '';
const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
// Si el principal llega al límite de uso (plan gratis), se prueba este, que tiene su propio cupo.
const GROQ_FALLBACK_MODEL = process.env.GROQ_FALLBACK_MODEL || 'openai/gpt-oss-20b';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'cambiar-esto';
const TZ = 'America/Argentina/Buenos_Aires';

// En Vercel el disco es de solo lectura salvo /tmp, que es temporal: sirve para la demo.
// En producción esto va a una base de datos.
const DATA_DIR = process.env.VERCEL ? '/tmp' : path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'servicios.json');
const REQ_FILE = path.join(DATA_DIR, 'solicitudes.json');

export const iaActiva = () => Boolean(GROQ_API_KEY);
export const modelo = GROQ_MODEL;

function loadEnv(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const loadServicios = async () =>
  existsSync(DATA_FILE) ? JSON.parse(await readFile(DATA_FILE, 'utf8')) : structuredClone(seed);
const saveServicios = (data) => writeFile(DATA_FILE, JSON.stringify(data, null, 2));
const loadSolicitudes = async () =>
  existsSync(REQ_FILE) ? JSON.parse(await readFile(REQ_FILE, 'utf8')) : [];

function nowAR() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(new Date()).map((p) => [p.type, p.value])
  );
  const legible = new Intl.DateTimeFormat('es-AR', {
    timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
  }).format(new Date());
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`, legible };
}

// Farmacia de turno según la rotación configurada.
function farmaciaDeTurno(s) {
  const t = s.farmacias?.turnos;
  if (!t?.orden?.length) return null;
  const { date, time } = nowAR();
  let days = Math.round((Date.parse(date) - Date.parse(t.inicio)) / 86400000);
  if (time < (t.cambio_hora || '08:00')) days -= 1; // antes del cambio sigue la de ayer
  const idx = ((days % t.orden.length) + t.orden.length) % t.orden.length;
  const nombre = t.orden[idx];
  return s.farmacias.lista.find((f) => f.nombre === nombre) || { nombre };
}

function systemPrompt(s) {
  const turno = farmaciaDeTurno(s);
  const { legible } = nowAR();
  return `Sos "${s.bot?.nombre || 'Arre'}", el asistente virtual oficial de la ciudad de ${s.ciudad}.
Fecha y hora actual: ${legible}.
Farmacia de turno AHORA: ${turno ? `${turno.nombre} — ${turno.direccion || ''} — Tel ${turno.telefono || ''}` : 'sin datos'}.

REGLAS:
- Respondé en español rioplatense, claro, cordial y BREVE (ideal para WhatsApp: pocas líneas, usá viñetas si hay listas).
- Usá SOLO la información de la BASE DE DATOS de abajo. Si algo no está, decí que no tenés ese dato y sugerí llamar al Municipio (${s.municipio?.telefono || ''}).
- Nunca inventes teléfonos, direcciones ni horarios.
- Ante una emergencia (accidente, incendio, violencia, riesgo de vida) indicá primero el número de emergencia correspondiente.
- No des diagnósticos médicos. Para salud derivá a guardia, CAPS o telemedicina.
- Neutralidad institucional: no hables de política, partidos ni candidatos.
- Para pedir un TURNO médico o hacer un RECLAMO (luminaria, bache, residuos, poda, etc.) pedí los datos que falten (nombre, DNI, teléfono, y especialidad o detalle/dirección del reclamo) y cuando los tengas usá la herramienta registrar_solicitud. Después confirmale al vecino el número de solicitud.

BASE DE DATOS (JSON):
${JSON.stringify(s, (k, v) => (k.startsWith('_') ? undefined : v))}`;
}

const TOOLS = [{
  type: 'function',
  function: {
    name: 'registrar_solicitud',
    description: 'Registra un pedido de turno médico (incluye telemedicina) o un reclamo vecinal.',
    parameters: {
      type: 'object',
      properties: {
        tipo: { type: 'string', enum: ['turno', 'reclamo'] },
        nombre: { type: 'string' },
        dni: { type: 'string' },
        telefono: { type: 'string' },
        detalle: { type: 'string', description: 'Especialidad y preferencia horaria (turno) o descripción y dirección (reclamo).' },
      },
      required: ['tipo', 'nombre', 'telefono', 'detalle'],
    },
  },
}];

async function registrarSolicitud(args) {
  const list = await loadSolicitudes();
  const item = {
    id: `${args.tipo === 'turno' ? 'T' : 'R'}-${String(list.length + 1).padStart(4, '0')}`,
    fecha: new Date().toISOString(),
    estado: 'pendiente',
    ...args,
  };
  list.push(item);
  await writeFile(REQ_FILE, JSON.stringify(list, null, 2));
  return item;
}

async function groqModel(model, messages) {
  const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${GROQ_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model, messages, tools: TOOLS, temperature: 0.3, max_tokens: 1200,
      // los modelos gpt-oss "razonan" antes de responder: en bajo alcanza y es más rápido
      ...(model.startsWith('openai/gpt-oss') && { reasoning_effort: 'low' }),
    }),
  });
  if (!r.ok) {
    const err = new Error(`Groq ${r.status} (${model}): ${(await r.text()).slice(0, 300)}`);
    err.status = r.status;
    throw err;
  }
  return (await r.json()).choices[0].message;
}

async function groq(messages) {
  try {
    return await groqModel(GROQ_MODEL, messages);
  } catch (e) {
    if (e.status !== 429 || !GROQ_FALLBACK_MODEL || GROQ_FALLBACK_MODEL === GROQ_MODEL) throw e;
    console.warn(`Límite en ${GROQ_MODEL}, uso ${GROQ_FALLBACK_MODEL}`);
    return groqModel(GROQ_FALLBACK_MODEL, messages);
  }
}

async function chatIA(history, s) {
  const messages = [{ role: 'system', content: systemPrompt(s) }, ...history];
  for (let i = 0; i < 3; i++) {
    const msg = await groq(messages);
    if (!msg.tool_calls?.length) return msg.content;
    messages.push({ role: 'assistant', content: msg.content || '', tool_calls: msg.tool_calls });
    for (const call of msg.tool_calls) {
      let result;
      try {
        result = await registrarSolicitud(JSON.parse(call.function.arguments || '{}'));
      } catch (e) {
        result = { error: String(e.message) };
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  return 'Registré tu pedido. Si necesitás algo más, escribime.';
}

// Respaldo sin IA (sin key o si Groq no responde): búsqueda por palabras clave.
function chatSinIA(text, s) {
  const t = text.toLowerCase();
  const turno = farmaciaDeTurno(s);
  if (/turno.*farmacia|farmacia.*turno|de turno/.test(t) && turno)
    return `💊 Farmacia de turno ahora: *${turno.nombre}*\n📍 ${turno.direccion}\n📞 ${turno.telefono}`;
  if (/farmacia/.test(t))
    return '💊 Farmacias:\n' + s.farmacias.lista.map((f) => `• ${f.nombre} — ${f.direccion} — ${f.horario}`).join('\n') +
      (turno ? `\n\nDe turno ahora: *${turno.nombre}*` : '');
  if (/banco|cajero/.test(t))
    return '🏦 Bancos:\n' + s.bancos.map((b) => `• ${b.nombre} — ${b.direccion} — ${b.horario_atencion} (cajeros ${b.cajeros})`).join('\n');
  if (/emergencia|urgencia|polic|bomber|ambulancia/.test(t))
    return '🚨 Emergencias:\n' + s.emergencias.map((e) => `• ${e.servicio}: ${e.telefono}`).join('\n');
  if (/telemedicina|videollamada/.test(t)) {
    const tm = s.salud.telemedicina;
    return `🩺 Telemedicina: ${tm.descripcion}\nHorario: ${tm.horario}\n${tm.como_acceder}`;
  }
  if (/hospital|guardia|caps|salita|salud/.test(t))
    return `🏥 ${s.salud.hospital.nombre} — ${s.salud.hospital.direccion} — Guardia ${s.salud.hospital.guardia}\n` +
      s.salud.caps.map((c) => `• ${c.nombre} — ${c.direccion} — ${c.horario}`).join('\n');
  if (/basura|residuo|recolecci/.test(t))
    return `♻️ Recolección: ${s.residuos.recoleccion}\nReciclables: ${s.residuos.reciclables}`;
  if (/tr[aá]mite|licencia|tasa|habilitaci/.test(t))
    return '📄 Trámites:\n' + s.tramites.map((x) => `• ${x.nombre}: ${x.donde}. Requisitos: ${x.requisitos}`).join('\n');
  return `(Modo sin IA) Puedo ayudarte con: farmacias, bancos, salud, telemedicina, trámites, residuos y emergencias. También podés llamar al Municipio: ${s.municipio.telefono}.`;
}

// ---------- API HTTP (misma para local y Vercel) ----------
function json(res, code, body) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

async function readBody(req, limit = 5e6) {
  if (req.body !== undefined) return typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body; // Vercel ya lo parsea
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > limit) throw new Error('Body demasiado grande');
  }
  return data ? JSON.parse(data) : {};
}

function isAdmin(req) {
  const a = Buffer.from(String(req.headers['x-admin-token'] || ''));
  const b = Buffer.from(ADMIN_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function handleApi(req, res, pathname) {
  try {
    if (pathname === '/api/config' && req.method === 'GET') {
      const s = await loadServicios();
      return json(res, 200, { nombre: s.bot?.nombre, saludo: s.bot?.saludo, ia: iaActiva() });
    }

    if (pathname === '/api/chat' && req.method === 'POST') {
      const { history = [] } = await readBody(req);
      const clean = history
        .filter((m) => ['user', 'assistant'].includes(m?.role) && typeof m.content === 'string')
        .slice(-12)
        .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
      const last = clean.at(-1)?.content || '';
      const s = await loadServicios();
      let reply, modo = 'ia';
      if (iaActiva()) {
        try { reply = await chatIA(clean, s); }
        catch (e) { console.error(e.message); reply = chatSinIA(last, s); modo = 'respaldo'; }
      } else { reply = chatSinIA(last, s); modo = 'sin-ia'; }
      return json(res, 200, { reply, modo });
    }

    if (pathname.startsWith('/api/admin/')) {
      if (!isAdmin(req)) return json(res, 401, { error: 'No autorizado' });
      if (pathname === '/api/admin/servicios' && req.method === 'GET') return json(res, 200, await loadServicios());
      if (pathname === '/api/admin/servicios' && req.method === 'PUT') {
        await saveServicios(await readBody(req));
        return json(res, 200, { ok: true });
      }
      if (pathname === '/api/admin/solicitudes' && req.method === 'GET') return json(res, 200, await loadSolicitudes());
    }

    return json(res, 404, { error: 'No encontrado' });
  } catch (e) {
    console.error(e);
    return json(res, 500, { error: 'Error interno' });
  }
}
