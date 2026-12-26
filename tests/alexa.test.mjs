// node --test tests/alexa.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { manejar, atender, fechaHoraEn, leerConfig, validarPeticion, crearDb, iguales } from '../js/alexa.js';

// Ahora = miércoles 16/12/2026, 21:06 en Madrid (20:06 UTC)
const AHORA = Date.parse('2026-12-16T20:06:00Z');
const SKILL = 'amzn1.ask.skill.prueba-1234';
const USUARIO = '11111111-1111-4111-8111-111111111111';
const ESPACIO = '22222222-2222-4222-8222-222222222222';
const config = { skillId: SKILL, usuario: USUARIO, espacio: ESPACIO, secreto: 'x'.repeat(30), compartido: false };

function dbFalsa({ miembro = true, falla = null } = {}) {
  const d = { eventos: [], lineas: [], borrados: [], n: 0 };
  d.miembro = async () => miembro;
  d.crearEventos = async (filas) => { if (falla) throw new Error(falla); return filas.map((f) => { const x = { id: `ev${++d.n}`, ...f }; d.eventos.push(x); return { id: x.id }; }); };
  d.crearLineas = async (filas) => { if (falla) throw new Error(falla); return filas.map((f) => { const x = { id: `li${++d.n}`, ...f }; d.lineas.push(x); return { id: x.id }; }); };
  d.borrar = async (tabla, ids) => { d.borrados.push([tabla, ids]); };
  return d;
}
const pet = (tipo, intent = null, slots = {}, attrs = {}, extra = {}) => ({
  version: '1.0',
  session: { application: { applicationId: SKILL }, attributes: attrs },
  request: { type: tipo, timestamp: new Date(AHORA).toISOString(), ...(intent ? { intent: { name: intent, slots: Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, { name: k, value: v }])) } } : {}) , ...extra },
});
const di = async (db, intent, slots, attrs, cfg = config) => manejar(pet('IntentRequest', intent, slots, attrs), { config: cfg, db, ahoraMs: AHORA });
const voz = (r) => r.cuerpo.response.outputSpeech.text;

test('fecha y hora en Madrid desde UTC (invierno, verano y cambio de día)', () => {
  assert.deepEqual(fechaHoraEn(Date.parse('2026-12-16T20:06:00Z')), { hoy: '2026-12-16', ahora: '21:06' });
  assert.deepEqual(fechaHoraEn(Date.parse('2026-12-16T23:30:00Z')), { hoy: '2026-12-17', ahora: '00:30' });
  assert.deepEqual(fechaHoraEn(Date.parse('2026-07-01T22:30:00Z')), { hoy: '2026-07-02', ahora: '00:30' });
  assert.deepEqual(fechaHoraEn(Date.parse('2026-03-29T00:59:00Z')), { hoy: '2026-03-29', ahora: '01:59' }); // justo antes del cambio de hora
  assert.deepEqual(fechaHoraEn(Date.parse('2026-03-29T01:00:00Z')), { hoy: '2026-03-29', ahora: '03:00' });
});

test('seguridad: skill ajena, petición vieja o sin skill se rechazan', async () => {
  const db = dbFalsa();
  const ajena = pet('IntentRequest', 'ComprarIntent', { articulo: 'leche' }); ajena.session.application.applicationId = 'amzn1.ask.skill.otra';
  assert.equal((await manejar(ajena, { config, db, ahoraMs: AHORA })).estado, 400);
  const vieja = pet('IntentRequest', 'ComprarIntent', { articulo: 'leche' }); vieja.request.timestamp = new Date(AHORA - 200000).toISOString();
  assert.equal((await manejar(vieja, { config, db, ahoraMs: AHORA })).estado, 400);
  const sin = pet('IntentRequest', 'ComprarIntent', { articulo: 'leche' }); delete sin.session;
  assert.equal((await manejar(sin, { config, db, ahoraMs: AHORA })).estado, 400);
  assert.equal((await manejar({}, { config, db, ahoraMs: AHORA })).estado, 400);
  assert.equal(db.lineas.length, 0);
  // también vale el identificador en context.System (así lo manda Alexa a veces)
  const ctx = pet('IntentRequest', 'ComprarIntent', { articulo: 'leche' }); delete ctx.session; ctx.context = { System: { application: { applicationId: SKILL } } };
  assert.equal((await manejar(ctx, { config, db, ahoraMs: AHORA })).estado, 200);
  assert.equal(validarPeticion(pet('LaunchRequest'), config, AHORA), null);
});

test('configuración: se pide todo y no se revela nada más', () => {
  assert.match(leerConfig({}).error, /ALEXA_SKILL_ID.*ALEXA_USER_ID.*ALEXA_ESPACIO_ID.*ALEXA_SECRET/);
  const bien = leerConfig({ ALEXA_SKILL_ID: SKILL, ALEXA_USER_ID: USUARIO, ALEXA_ESPACIO_ID: ESPACIO, ALEXA_SECRET: 'y'.repeat(24), ALEXA_COMPARTIDO: '1' });
  assert.equal(bien.config.compartido, true); assert.equal(bien.config.usuario, USUARIO);
  assert.equal(leerConfig({ ALEXA_SKILL_ID: SKILL, ALEXA_USER_ID: 'no-es-uuid', ALEXA_ESPACIO_ID: ESPACIO, ALEXA_SECRET: 'y'.repeat(24) }).error.includes('ALEXA_USER_ID'), true);
  assert.ok(iguales('abc', 'abc') && !iguales('abc', 'abd') && !iguales('abc', 'abcd'));
});

test('abrir la skill', async () => {
  const r = await manejar(pet('LaunchRequest'), { config, db: dbFalsa(), ahoraMs: AHORA });
  assert.equal(r.estado, 200); assert.equal(r.cuerpo.response.shouldEndSession, false);
  assert.match(voz(r), /añade leche y pan/);
  assert.ok(r.cuerpo.response.reprompt);
});

test('compra: una línea por artículo, en el calendario fijo y como el usuario fijo', async () => {
  const db = dbFalsa();
  const r = await di(db, 'ComprarIntent', { articulo: 'leche y pan' });
  assert.deepEqual(db.lineas.map((l) => l.texto), ['Leche', 'Pan']);
  assert.ok(db.lineas.every((l) => l.espacio_id === ESPACIO && l.evento_id === null && l.creado_por === USUARIO));
  assert.ok(db.lineas[1].orden > db.lineas[0].orden);
  assert.match(voz(r), /Apuntado en la compra: Leche y Pan\. ¿Algo más\?/);
  assert.equal(r.cuerpo.response.shouldEndSession, false);
  assert.deepEqual(r.cuerpo.sessionAttributes.ultimo.ids, ['li1', 'li2']);
});

test('compra: varias formas de decirlo, «a la compra» que llega dentro del hueco, comas y repetidos', async () => {
  const db = dbFalsa();
  await di(db, 'ComprarIntent', { articulo: 'huevos a la compra' });
  await di(db, 'ComprarIntent', { articulo: 'papel higiénico en la lista de la compra' });
  await di(db, 'ComprarIntent', { articulo: 'arroz, sal y aceite de oliva' });
  await di(db, 'ComprarIntent', { articulo: 'la leche y leche' });
  assert.deepEqual(db.lineas.map((l) => l.texto), ['Huevos', 'Papel higiénico', 'Arroz', 'Sal', 'Aceite de oliva', 'Leche']);
});

test('compra: sin hueco o vacío no guarda nada y lo dice', async () => {
  const db = dbFalsa();
  assert.match(voz(await di(db, 'ComprarIntent', {})), /No he entendido qué apuntar/);
  assert.match(voz(await di(db, 'ComprarIntent', { articulo: 'a la compra' })), /No he entendido qué apuntar/);
  assert.equal(db.lineas.length, 0);
});

test('compra: lista llena (error de la base de datos) → mensaje claro y sin detalles', async () => {
  const db = dbFalsa({ falla: 'La lista de la compra ya tiene 300 líneas.' });
  const r = await di(db, 'ComprarIntent', { articulo: 'leche' });
  assert.match(voz(r), /ya está llena/); assert.equal(r.cuerpo.response.shouldEndSession, true);
  const r2 = await di(dbFalsa({ falla: 'connection refused 10.0.0.1' }), 'ComprarIntent', { articulo: 'leche' });
  assert.match(voz(r2), /No he podido guardarlo/); assert.ok(!voz(r2).includes('10.0.0.1'));
});

test('evento completo: «cita dentista el martes a las 12»', async () => {
  const db = dbFalsa();
  const r = await di(db, 'EventoIntent', { frase: 'cita dentista el martes a las 12' });
  assert.equal(db.eventos.length, 1);
  const e = db.eventos[0];
  assert.deepEqual({ tipo: e.tipo, titulo: e.titulo, fecha: e.fecha, hora_inicio: e.hora_inicio, hora_fin: e.hora_fin, repeticion: e.repeticion, compartido: e.compartido }, { tipo: 'compromiso', titulo: 'Dentista', fecha: '2026-12-22', hora_inicio: '12:00', hora_fin: null, repeticion: null, compartido: false });
  assert.equal(e.owner_id, USUARIO); assert.equal(e.creado_por, USUARIO); assert.equal(e.espacio_id, ESPACIO);
  assert.match(voz(r), /Guardado: cita Dentista, el martes 22 de diciembre a las 12:00\./);
});

test('evento: «de todos» solo si se configura', async () => {
  const db = dbFalsa();
  await di(db, 'EventoIntent', { frase: 'plan cena con los suegros mañana a las 9 de la noche' }, {}, { ...config, compartido: true });
  assert.equal(db.eventos[0].compartido, true);
  assert.equal(db.eventos[0].hora_inicio, '21:00'); assert.equal(db.eventos[0].fecha, '2026-12-17');
});

test('evento: hoy, mañana y hora con el reloj de Madrid', async () => {
  const db = dbFalsa();
  const r = await di(db, 'EventoIntent', { frase: 'tarea sacar al perro hoy a las 22' });
  assert.equal(db.eventos[0].fecha, '2026-12-16'); assert.match(voz(r), /hoy a las 22:00/);
  const r2 = await di(db, 'EventoIntent', { frase: 'deporte pádel mañana' });
  assert.match(voz(r2), /mañana\./);
});

test('evento que se repite: lo dice', async () => {
  const db = dbFalsa();
  const r = await di(db, 'EventoIntent', { frase: 'deporte pilates los lunes y miércoles a las 7 de la tarde hasta el 15 de enero' });
  const e = db.eventos[0];
  assert.equal(e.repeticion, 'semanal'); assert.deepEqual(e.dias_semana, [0, 2]); assert.equal(e.hora_inicio, '19:00'); assert.equal(e.repite_hasta, '2027-01-15');
  assert.match(voz(r), /Se repite los lunes y miércoles hasta el 15 de enero/);
  const r2 = await di(db, 'EventoIntent', { frase: 'yoga todos los sábados a las 10' });
  assert.match(voz(r2), /Se repite todos los sábados/);
});

test('evento sin día: pregunta «¿Para qué día?» y guarda con la respuesta', async () => {
  const db = dbFalsa();
  const r = await di(db, 'EventoIntent', { frase: 'cita dentista a las 12' });
  assert.equal(db.eventos.length, 0);
  assert.match(voz(r), /Cita Dentista\. ¿Para qué día\?/);
  assert.equal(r.cuerpo.response.shouldEndSession, false);
  const r2 = await di(db, 'DiaIntent', { dia: '2026-12-22' }, r.cuerpo.sessionAttributes);
  assert.equal(db.eventos.length, 1);
  assert.deepEqual([db.eventos[0].titulo, db.eventos[0].fecha, db.eventos[0].hora_inicio, db.eventos[0].tipo], ['Dentista', '2026-12-22', '12:00', 'compromiso']);
  assert.match(voz(r2), /Guardado: cita Dentista, el martes 22 de diciembre a las 12:00/);
  assert.equal(r2.cuerpo.sessionAttributes.pendiente, undefined);
});

test('día pendiente: semana, fecha pasada o respuesta sin pendiente', async () => {
  const db = dbFalsa();
  const p = (await di(db, 'EventoIntent', { frase: 'dentista' })).cuerpo.sessionAttributes;
  assert.match(voz(await di(db, 'DiaIntent', { dia: '2026-W52' }, p)), /día concreto/);
  assert.match(voz(await di(db, 'DiaIntent', { dia: '2026-12-10' }, p)), /ya ha pasado/);
  assert.match(voz(await di(db, 'DiaIntent', {}, p)), /día concreto/);
  assert.match(voz(await di(db, 'DiaIntent', { dia: '2026-12-22' }, {})), /nada pendiente/);
  assert.equal(db.eventos.length, 0);
  const ok = await di(db, 'DiaIntent', { dia: '2026-12-16' }, p); // hoy vale
  assert.equal(db.eventos[0].fecha, '2026-12-16'); assert.match(voz(ok), /hoy/);
});

test('evento: sin título, sin hueco o dicho como compra', async () => {
  const db = dbFalsa();
  assert.match(voz(await di(db, 'EventoIntent', { frase: 'el martes a las 12' })), /No he entendido qué es/);
  assert.match(voz(await di(db, 'EventoIntent', {})), /¿Qué quieres crear\?/);
  const r = await di(db, 'EventoIntent', { frase: 'añade leche a la compra' });
  assert.equal(db.eventos.length, 0); assert.deepEqual(db.lineas.map((l) => l.texto), ['Leche']); assert.match(voz(r), /Apuntado en la compra/);
});

test('deshacer: quita lo último (compra o evento) y solo una vez', async () => {
  const db = dbFalsa();
  const a = await di(db, 'ComprarIntent', { articulo: 'leche y pan' });
  const b = await di(db, 'DeshacerIntent', {}, a.cuerpo.sessionAttributes);
  assert.deepEqual(db.borrados, [['lineas', ['li1', 'li2']]]); assert.match(voz(b), /he quitado Leche y Pan/);
  assert.match(voz(await di(db, 'DeshacerIntent', {}, b.cuerpo.sessionAttributes)), /nada que deshacer/);
  const e = await di(db, 'EventoIntent', { frase: 'cita dentista el martes' });
  await di(db, 'DeshacerIntent', {}, e.cuerpo.sessionAttributes);
  assert.deepEqual(db.borrados[1], ['eventos', ['ev3']]);
});

test('«añade cita dentista el martes» dicho con el verbo de la compra se crea como evento', async () => {
  const db = dbFalsa();
  const r = await di(db, 'ComprarIntent', { articulo: 'cita dentista el martes a las 12' });
  assert.equal(db.lineas.length, 0); assert.equal(db.eventos.length, 1); assert.match(voz(r), /Guardado: cita Dentista/);
  await di(db, 'ComprarIntent', { articulo: 'una tarea sacar al perro mañana' });
  assert.equal(db.eventos[1].tipo, 'tarea');
  await di(db, 'ComprarIntent', { articulo: 'planchas de lasaña' }); // «plan…» dentro de otra palabra no cuenta
  assert.deepEqual(db.lineas.map((l) => l.texto), ['Planchas de lasaña']);
});

test('la clave también puede ir al final de la dirección (sin «?»)', async () => {
  const { sb } = clienteFalso();
  const opts = { env: env(ENV), crearCliente: async () => sb, ahoraMs: AHORA };
  const cuerpo = pet('LaunchRequest');
  assert.equal((await atender(peticionHttp('https://x.test/functions/v1/alexa/clave-larga-de-prueba-0123456789', 'POST', cuerpo), opts)).status, 200);
  assert.equal((await atender(peticionHttp('https://x.test/functions/v1/alexa/clave-mala-0123456789012345', 'POST', cuerpo), opts)).status, 401);
  assert.equal((await atender(peticionHttp('https://x.test/functions/v1/alexa', 'POST', cuerpo), opts)).status, 401);
});

test('terminar, ayuda, intención desconocida y fin de sesión', async () => {
  const db = dbFalsa();
  for (const n of ['FinIntent', 'AMAZON.NoIntent', 'AMAZON.StopIntent', 'AMAZON.CancelIntent']) {
    const r = await di(db, n, {}); assert.equal(r.cuerpo.response.shouldEndSession, true, n);
  }
  assert.match(voz(await di(db, 'AMAZON.HelpIntent', {})), /deshaz/);
  assert.match(voz(await di(db, 'AMAZON.FallbackIntent', {})), /No te he entendido/);
  assert.match(voz(await di(db, 'IntentRaro', {})), /No te he entendido/);
  const fin = await manejar(pet('SessionEndedRequest'), { config, db, ahoraMs: AHORA });
  assert.deepEqual(fin.cuerpo, { version: '1.0', response: {} });
});

test('si el usuario no es del calendario configurado, no escribe nada', async () => {
  const db = dbFalsa({ miembro: false });
  const r = await di(db, 'ComprarIntent', { articulo: 'leche' });
  assert.match(voz(r), /no está bien configurado/); assert.equal(db.lineas.length, 0);
});

// ----- la puerta de entrada: clave de la URL, método, cuerpo -----
const env = (o) => (k) => o[k];
const ENV = { ALEXA_SKILL_ID: SKILL, ALEXA_USER_ID: USUARIO, ALEXA_ESPACIO_ID: ESPACIO, ALEXA_SECRET: 'clave-larga-de-prueba-0123456789' };
function clienteFalso() {
  const llamadas = [];
  const cadena = (tabla, pasos = []) => new Proxy({}, {
    get: (_, m) => {
      if (m === 'then') {
        const fin = pasos.some(([n]) => n === 'insert') ? { data: pasos.find(([n]) => n === 'insert')[1].map((f, i) => ({ id: `${tabla}-${i}` })), error: null } : { data: tabla === 'miembros' ? [{ user_id: USUARIO }] : [], error: null };
        llamadas.push({ tabla, pasos }); return (res) => res(fin);
      }
      return (...a) => cadena(tabla, [...pasos, [m, ...a]]);
    },
  });
  return { sb: { from: (t) => cadena(t) }, llamadas };
}
const peticionHttp = (url, metodo, cuerpo) => new Request(url, { method: metodo, body: metodo === 'POST' ? JSON.stringify(cuerpo) : undefined });

test('puerta de entrada: sin clave, con clave mala, GET y cuerpo roto', async () => {
  const { sb, llamadas } = clienteFalso();
  const opts = { env: env(ENV), crearCliente: async () => sb, ahoraMs: AHORA };
  const cuerpo = pet('IntentRequest', 'ComprarIntent', { articulo: 'leche' });
  assert.equal((await atender(peticionHttp('https://x.test/alexa', 'POST', cuerpo), opts)).status, 401);
  assert.equal((await atender(peticionHttp('https://x.test/alexa?s=mala', 'POST', cuerpo), opts)).status, 401);
  assert.equal((await atender(peticionHttp('https://x.test/alexa?s=clave-larga-de-prueba-0123456789', 'GET'), opts)).status, 405);
  const roto = new Request('https://x.test/alexa?s=clave-larga-de-prueba-0123456789', { method: 'POST', body: '{no es json' });
  assert.equal((await atender(roto, opts)).status, 400);
  assert.equal((await atender(peticionHttp('https://x.test/alexa?s=clave-larga-de-prueba-0123456789', 'POST', null), opts)).status, 400);
  assert.equal(llamadas.length, 0, 'sin clave correcta no se toca la base de datos');
  const sinConfig = await atender(peticionHttp('https://x.test/alexa?s=x', 'POST', cuerpo), { ...opts, env: env({}) });
  assert.equal(sinConfig.status, 500); assert.deepEqual(await sinConfig.json(), { error: 'configuración incompleta' });
});

test('puerta de entrada: petición buena → respuesta de Alexa y escritura en la base', async () => {
  const { sb, llamadas } = clienteFalso();
  const r = await atender(peticionHttp('https://x.test/alexa?s=clave-larga-de-prueba-0123456789', 'POST', pet('IntentRequest', 'ComprarIntent', { articulo: 'leche y pan' })), { env: env(ENV), crearCliente: async () => sb, ahoraMs: AHORA });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.match(j.response.outputSpeech.text, /Apuntado en la compra: Leche y Pan/);
  const ins = llamadas.find((l) => l.tabla === 'lineas').pasos.find(([n]) => n === 'insert');
  assert.deepEqual(ins[1].map((f) => [f.texto, f.espacio_id, f.creado_por]), [['Leche', ESPACIO, USUARIO], ['Pan', ESPACIO, USUARIO]]);
});

test('crearDb: eventos con defaultToNull:false y borrado limitado al calendario', async () => {
  const { sb, llamadas } = clienteFalso();
  const db = crearDb(sb, ESPACIO);
  await db.crearEventos([{ titulo: 'x' }]);
  assert.deepEqual(llamadas[0].pasos.find(([n]) => n === 'insert')[2], { defaultToNull: false });
  await db.borrar('lineas', ['a', 'b']);
  const pasos = llamadas[1].pasos;
  assert.deepEqual(pasos.find(([n]) => n === 'eq'), ['eq', 'espacio_id', ESPACIO]);
  assert.deepEqual(pasos.find(([n]) => n === 'in'), ['in', 'id', ['a', 'b']]);
});
