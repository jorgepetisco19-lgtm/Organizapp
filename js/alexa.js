// Skill de Alexa de Organizapp: la lógica, sin red ni pantalla (se prueba sola con Node).
// La Edge Function `supabase/functions/alexa/index.ts` se genera con `node tools/generar-alexa.mjs` juntando este archivo,
// js/frase.js y js/util.js en uno solo (el editor de Supabase solo acepta un archivo).
//
// Qué hace:
//  · «añade leche y pan» → líneas en la lista de la compra del calendario fijo (un artículo por «y» o coma).
//  · «crea cita dentista el martes a las 12» → evento del usuario fijo en el calendario fijo (mismo intérprete que la caja de frases).
//  · Si falta el día pregunta «¿Para qué día?». «deshaz» quita lo último. Siempre dice en voz alta lo que ha guardado.
import { interpretarFrase, articulosDeTexto } from './frase.js';
import { fechaLarga, esFechaISO, sumarDias, nombreMes } from './util.js';

export const ZONA_ALEXA = 'Europe/Madrid';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIPO_VOZ = { plan: 'plan', compromiso: 'cita', tarea: 'tarea', deporte: 'deporte' };
const DIAS_PLURAL = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados', 'domingos'];
const AYUDA = 'Puedes decir, por ejemplo: añade leche y pan, o: crea cita dentista el martes a las 12.';

const encoder = new TextEncoder();
// Comparación que no se corta al primer carácter distinto (para no dar pistas sobre la clave)
export function iguales(a, b) {
  const x = encoder.encode(String(a)), y = encoder.encode(String(b));
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] || 0) ^ (y[i] || 0);
  return d === 0;
}

// Fecha y hora de ahora en España (la función corre en UTC)
export function fechaHoraEn(ms, zona = ZONA_ALEXA) {
  const partes = new Intl.DateTimeFormat('en-GB', { timeZone: zona, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
  const g = (t) => partes.find((x) => x.type === t).value;
  return { hoy: `${g('year')}-${g('month')}-${g('day')}`, ahora: `${g('hour')}:${g('minute')}` };
}

// Lee la configuración de los secretos de Supabase. Devuelve { config } o { error } (sin revelar nada más que lo que falta).
export function leerConfig(env) {
  const faltan = [];
  const skillId = String(env.ALEXA_SKILL_ID || '').trim();
  const usuario = String(env.ALEXA_USER_ID || '').trim();
  const espacio = String(env.ALEXA_ESPACIO_ID || '').trim();
  const secreto = String(env.ALEXA_SECRET || '').trim();
  if (!skillId.startsWith('amzn1.ask.skill.')) faltan.push('ALEXA_SKILL_ID');
  if (!UUID.test(usuario)) faltan.push('ALEXA_USER_ID');
  if (!UUID.test(espacio)) faltan.push('ALEXA_ESPACIO_ID');
  if (secreto.length < 24) faltan.push('ALEXA_SECRET (mínimo 24 caracteres)');
  if (faltan.length) return { error: `Faltan o están mal estos secretos: ${faltan.join(', ')}` };
  return { config: { skillId, usuario, espacio, secreto, compartido: String(env.ALEXA_COMPARTIDO || '') === '1' } };
}

// Solo vale una petición de TU skill y reciente (Amazon exige 150 s)
export function validarPeticion(c, config, ahoraMs = Date.now()) {
  const id = c && c.session && c.session.application && c.session.application.applicationId
    || c && c.context && c.context.System && c.context.System.application && c.context.System.application.applicationId;
  if (!id || !iguales(id, config.skillId)) return 'skill no autorizada';
  const t = Date.parse(c && c.request && c.request.timestamp);
  if (!Number.isFinite(t) || Math.abs(ahoraMs - t) > 150000) return 'petición caducada';
  return null;
}

// ---------- cómo se dice ----------
const lista = (a) => (a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} y ${a[a.length - 1]}`);
function diaVoz(iso, hoy) {
  if (iso === hoy) return 'hoy';
  if (iso === sumarDias(hoy, 1)) return 'mañana';
  if (iso === sumarDias(hoy, 2)) return 'pasado mañana';
  return `el ${fechaLarga(iso)}`;
}
const horaVoz = (h) => { const [hh, mm] = h.split(':').map(Number); return `${hh === 1 ? 'a la' : 'a las'} ${hh}:${String(mm).padStart(2, '0')}`; };
function repeticionVoz(r) {
  const d = r.dias || [];
  let t = d.length === 7 ? 'Se repite todos los días' : d.length === 1 ? `Se repite todos los ${DIAS_PLURAL[d[0]]}` : `Se repite los ${lista(d.map((i) => DIAS_PLURAL[i]))}`;
  if (r.repite_hasta) { const [, m, dd] = r.repite_hasta.split('-').map(Number); t += ` hasta el ${dd} de ${nombreMes(m)}`; }
  return t;
}

function respuesta(texto, { fin = false, reprompt = '¿Algo más?', attrs = {} } = {}) {
  return {
    version: '1.0', sessionAttributes: attrs,
    response: { outputSpeech: { type: 'PlainText', text: texto }, ...(fin ? {} : { reprompt: { outputSpeech: { type: 'PlainText', text: reprompt } } }), shouldEndSession: fin },
  };
}

// «leche a la compra» → «leche»
const limpiarCompra = (t) => String(t || '')
  .replace(/\b(?:(?:a|en|de|para)\s+(?:la|mi|nuestra)\s+(?:lista\s+(?:de\s+)?(?:la\s+)?)?compras?|(?:a|en)\s+la\s+lista)\b/ig, ' ')
  .replace(/\s+/g, ' ').trim();

// ---------- la petición ----------
// c = JSON de Alexa. db = { crearEventos(filas), crearLineas(filas), borrar(tabla, ids), miembro(usuario) }.
// Devuelve { estado, cuerpo }.
export async function manejar(c, { config, db, ahoraMs = Date.now() }) {
  const error = validarPeticion(c, config, ahoraMs);
  if (error) return { estado: 400, cuerpo: { error } };
  const { hoy, ahora } = fechaHoraEn(ahoraMs);
  const tipo = c.request && c.request.type;
  if (tipo === 'SessionEndedRequest') return { estado: 200, cuerpo: { version: '1.0', response: {} } };

  const attrs = { ...((c.session && c.session.attributes) || {}) };
  const slot = (n) => {
    const s = c.request.intent && c.request.intent.slots && c.request.intent.slots[n];
    return s && typeof s.value === 'string' ? s.value.trim() : '';
  };
  const ok = (r) => ({ estado: 200, cuerpo: r });

  if (tipo === 'LaunchRequest') return ok(respuesta(`Hola. ${AYUDA} ¿Qué apunto?`, { reprompt: '¿Qué apunto?', attrs }));
  if (tipo !== 'IntentRequest') return ok(respuesta(`No te he entendido. ${AYUDA}`, { attrs }));

  const nombre = c.request.intent && c.request.intent.name;
  try {
    if (db.miembro && !(await db.miembro(config.usuario))) {
      console.error('alexa: ALEXA_USER_ID no es miembro del calendario ALEXA_ESPACIO_ID');
      return ok(respuesta('El calendario de Organizapp no está bien configurado. Revisa los secretos de la función.', { fin: true }));
    }

    async function guardarCompra(articulos, avisos) {
      const base = Date.now();
      const filas = articulos.map((texto, i) => ({ espacio_id: config.espacio, evento_id: null, texto, orden: base + i, creado_por: config.usuario }));
      const creadas = await db.crearLineas(filas);
      attrs.ultimo = { tipo: 'compra', ids: creadas.map((x) => x.id), texto: lista(articulos) };
      delete attrs.pendiente;
      const extra = avisos.length ? ` ${avisos.join(' ')}` : '';
      return ok(respuesta(`Apuntado en la compra: ${lista(articulos)}.${extra} ¿Algo más?`, { attrs }));
    }

    async function guardarEvento(r, fecha) {
      const fila = {
        espacio_id: config.espacio, owner_id: config.usuario, creado_por: config.usuario, compartido: config.compartido,
        tipo: r.tipo, titulo: r.titulo, fecha, hora_inicio: r.hora_inicio || null, hora_fin: r.hora_fin || null, notas: null,
        repeticion: r.repeticion || null, repite_hasta: r.repite_hasta || null,
        ...(r.dias_semana ? { dias_semana: r.dias_semana } : {}),
      };
      const creados = await db.crearEventos([fila]);
      attrs.ultimo = { tipo: 'evento', ids: creados.map((x) => x.id), texto: r.titulo };
      delete attrs.pendiente;
      let t = `Guardado: ${TIPO_VOZ[r.tipo]} ${r.titulo}, ${diaVoz(fecha, hoy)}${r.hora_inicio ? ` ${horaVoz(r.hora_inicio)}` : ''}.`;
      if (r.repeticion) t += ` ${repeticionVoz(r)}.`;
      if (r.avisos && r.avisos.length) t += ` ${r.avisos.join(' ')}`;
      return ok(respuesta(`${t} ¿Algo más?`, { attrs }));
    }

    async function crearDesdeFrase(frase) {
      if (!frase) return ok(respuesta('¿Qué quieres crear? Por ejemplo: crea cita dentista el martes a las 12.', { attrs }));
      const r = interpretarFrase(frase, { hoy, ahora });
      if (r.accion === 'compra') return r.ok ? await guardarCompra(r.articulos, r.avisos) : ok(respuesta('No he entendido qué apuntar.', { attrs }));
      if (!r.ok) return ok(respuesta('No he entendido qué es. Prueba así: crea cita dentista el martes a las 12.', { attrs }));
      if (r.sinDia && !r.repeticion) {
        attrs.pendiente = { tipo: r.tipo, titulo: r.titulo, hora_inicio: r.hora_inicio, hora_fin: r.hora_fin, avisos: r.avisos };
        return ok(respuesta(`${TIPO_VOZ[r.tipo][0].toUpperCase() + TIPO_VOZ[r.tipo].slice(1)} ${r.titulo}. ¿Para qué día?`, { reprompt: '¿Para qué día? Por ejemplo, mañana o el martes.', attrs }));
      }
      return await guardarEvento(r, r.fecha);
    }

    switch (nombre) {
      case 'ComprarIntent': {
        // «añade cita dentista el martes»: si empieza por cita/tarea/deporte/plan es un evento, no la compra
        if (/^(?:una?\s+)?(?:cita|tarea|deporte|plan)\b/i.test(slot('articulo'))) return await crearDesdeFrase(slot('articulo'));
        const { articulos, avisos } = articulosDeTexto(limpiarCompra(slot('articulo')));
        if (!articulos.length) return ok(respuesta('No he entendido qué apuntar. Di, por ejemplo: añade leche y pan.', { attrs }));
        return await guardarCompra(articulos, avisos);
      }
      case 'EventoIntent':
        return await crearDesdeFrase(slot('frase'));
      case 'DiaIntent': {
        const p = attrs.pendiente;
        if (!p) return ok(respuesta(`No tengo nada pendiente de día. ${AYUDA}`, { attrs }));
        const v = slot('dia');
        if (!esFechaISO(v)) return ok(respuesta('Dime un día concreto, por ejemplo mañana, el martes o el 15 de enero.', { reprompt: '¿Para qué día?', attrs }));
        if (v < hoy) return ok(respuesta('Ese día ya ha pasado. ¿Para qué día?', { reprompt: '¿Para qué día?', attrs }));
        return await guardarEvento({ ...p, repeticion: null, repite_hasta: null, dias_semana: null }, v);
      }
      case 'DeshacerIntent': {
        const u = attrs.ultimo;
        if (!u || !u.ids || !u.ids.length) return ok(respuesta('No tengo nada que deshacer. ¿Algo más?', { attrs }));
        await db.borrar(u.tipo === 'compra' ? 'lineas' : 'eventos', u.ids);
        delete attrs.ultimo;
        return ok(respuesta(`Hecho, he quitado ${u.texto}. ¿Algo más?`, { attrs }));
      }
      case 'AMAZON.HelpIntent':
        return ok(respuesta(`${AYUDA} Para quitar lo último di: deshaz. Para terminar, di: nada más.`, { attrs }));
      case 'AMAZON.YesIntent':
        return ok(respuesta('Dime qué apunto.', { reprompt: '¿Qué apunto?', attrs }));
      case 'FinIntent': case 'AMAZON.NoIntent': case 'AMAZON.StopIntent': case 'AMAZON.CancelIntent': case 'AMAZON.NavigateHomeIntent':
        return ok(respuesta('Vale, hasta luego.', { fin: true }));
      default:
        return ok(respuesta(`No te he entendido. ${AYUDA}`, { attrs }));
    }
  } catch (e) {
    console.error('alexa:', e && e.message ? e.message : e);
    const m = String(e && e.message || '');
    const t = m.includes('300 líneas') ? 'La lista de la compra ya está llena.' : 'No he podido guardarlo. Prueba otra vez en un momento.';
    return ok(respuesta(t, { fin: true }));
  }
}

// ---------- la base de datos (supabase-js con la clave de servicio, que la función recibe sola; nadie la ve) ----------
export function crearDb(sb, espacioId) {
  const salida = ({ data, error }) => { if (error) throw new Error(error.message || String(error)); return data; };
  return {
    miembro: async (usuario) => salida(await sb.from('miembros').select('user_id').eq('espacio_id', espacioId).eq('user_id', usuario).limit(1)).length > 0,
    crearEventos: async (filas) => salida(await sb.from('eventos').insert(filas, { defaultToNull: false }).select('id')),
    crearLineas: async (filas) => salida(await sb.from('lineas').insert(filas).select('id')),
    borrar: async (tabla, ids) => salida(await sb.from(tabla).delete().eq('espacio_id', espacioId).in('id', ids).select('id')),
  };
}

// ---------- la puerta de entrada (la usa index.ts; recibe una Request estándar y devuelve una Response) ----------
// Orden de comprobaciones: método → configuración → clave de la URL (?s=…) → JSON → skill y hora (en manejar).
export async function atender(req, { env, crearCliente, ahoraMs = Date.now() }) {
  const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  if (req.method !== 'POST') return json({ error: 'solo POST' }, 405);
  const { config, error } = leerConfig({
    ALEXA_SKILL_ID: env('ALEXA_SKILL_ID'), ALEXA_USER_ID: env('ALEXA_USER_ID'), ALEXA_ESPACIO_ID: env('ALEXA_ESPACIO_ID'),
    ALEXA_SECRET: env('ALEXA_SECRET'), ALEXA_COMPARTIDO: env('ALEXA_COMPARTIDO'),
  });
  if (error) { console.error('alexa: ' + error); return json({ error: 'configuración incompleta' }, 500); }
  // La clave puede ir como ?s=… o como último trozo de la dirección (…/alexa/CLAVE), por si la consola de Amazon no admite «?».
  const url = new URL(req.url);
  const clave = url.searchParams.get('s') || decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
  if (!iguales(clave, config.secreto)) return json({ error: 'no autorizado' }, 401);
  let c;
  try {
    const t = await req.text();
    if (t.length > 65536) throw new Error('demasiado grande');
    c = JSON.parse(t);
    if (!c || typeof c !== 'object') throw new Error('no es un objeto');
  } catch { return json({ error: 'petición no válida' }, 400); }
  const sb = await crearCliente();
  const { estado, cuerpo } = await manejar(c, { config, db: crearDb(sb, config.espacio), ahoraMs });
  return json(cuerpo, estado);
}
