// Prueba de punta a punta de la función de Alexa EJECUTANDO el archivo real (supabase/functions/alexa/index.ts) con Deno,
// con la librería real supabase-js y un servidor que imita la API de la base de datos (PostgREST).
// Uso:  DENO=/ruta/a/deno node tests/e2e/alexa_deno.mjs      (necesita Deno; sin él se salta)
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DENO = process.env.DENO || 'deno';
if (spawnSync(DENO, ['--version']).status !== 0) { console.log('Deno no está instalado: prueba saltada'); process.exit(0); }

const SKILL = 'amzn1.ask.skill.prueba-e2e', USUARIO = '11111111-1111-4111-8111-111111111111', ESPACIO = '22222222-2222-4222-8222-222222222222';
const CLAVE_URL = 'clave-larga-de-prueba-0123456789';
const peticiones = []; let n = 0;
const bd = http.createServer((req, res) => {
  let cuerpo = ''; req.on('data', (d) => (cuerpo += d)); req.on('end', () => {
    const u = new URL(req.url, 'http://x'); const t = u.pathname.split('/').pop();
    peticiones.push({ metodo: req.method, tabla: t, query: u.search, prefer: req.headers.prefer || '', auth: req.headers.authorization || '', cuerpo: cuerpo ? JSON.parse(cuerpo) : null });
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET' && t === 'miembros') return res.end(JSON.stringify([{ user_id: USUARIO }]));
    if (req.method === 'POST') { const filas = JSON.parse(cuerpo); res.statusCode = 201; return res.end(JSON.stringify(filas.map(() => ({ id: `id-${++n}` })))); }
    if (req.method === 'DELETE') return res.end(JSON.stringify([{ id: 'x' }]));
    res.statusCode = 404; res.end('{}');
  });
});
await new Promise((r) => bd.listen(0, '127.0.0.1', r));
const puertoBD = bd.address().port;

// Se copia a una carpeta vacía: el proyecto tiene package.json y Deno lo trataría como proyecto de Node (Supabase no).
const carpeta = mkdtempSync(join(tmpdir(), 'alexa-'));
copyFileSync(join(raiz, 'supabase/functions/alexa/index.ts'), join(carpeta, 'index.ts'));
const deno = spawn(DENO, ['run', '--allow-net', '--allow-env', '--no-prompt', join(carpeta, 'index.ts')], {
  cwd: carpeta,
  env: { ...process.env, SUPABASE_URL: `http://127.0.0.1:${puertoBD}`, SUPABASE_SERVICE_ROLE_KEY: 'clave-de-servicio-falsa', ALEXA_SECRET: CLAVE_URL, ALEXA_SKILL_ID: SKILL, ALEXA_USER_ID: USUARIO, ALEXA_ESPACIO_ID: ESPACIO },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = ''; deno.stdout.on('data', (d) => (log += d)); deno.stderr.on('data', (d) => (log += d));
let fallos = 0;
const comprobar = (c, m) => { console.log((c ? '  OK  ' : '  FALLO ') + m); if (!c) fallos++; };
try {
  const URLF = 'http://127.0.0.1:8000/';
  for (let i = 0; i < 100; i++) { try { await fetch(URLF); break; } catch { await new Promise((r) => setTimeout(r, 300)); } }
  const pet = (intent, slots = {}, attrs = {}) => ({ version: '1.0', session: { application: { applicationId: SKILL }, attributes: attrs },
    request: { type: 'IntentRequest', timestamp: new Date().toISOString(), intent: { name: intent, slots: Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, { name: k, value: v }])) } } });
  const llamar = (cuerpo, clave = CLAVE_URL) => fetch(`${URLF}?s=${clave}`, { method: 'POST', body: JSON.stringify(cuerpo) });

  let r = await llamar(pet('ComprarIntent', { articulo: 'leche y pan' }), 'mala');
  comprobar(r.status === 401 && peticiones.length === 0, 'clave mala → 401 y no se toca la base de datos');
  r = await llamar(pet('ComprarIntent', { articulo: 'leche y pan' }));
  let j = await r.json();
  comprobar(r.status === 200 && /Apuntado en la compra: Leche y Pan/.test(j.response.outputSpeech.text), 'compra: respuesta de Alexa ' + JSON.stringify(j.response.outputSpeech.text));
  const ins = peticiones.find((p) => p.metodo === 'POST' && p.tabla === 'lineas');
  comprobar(ins && ins.cuerpo.length === 2 && ins.cuerpo[0].texto === 'Leche' && ins.cuerpo[0].espacio_id === ESPACIO && ins.cuerpo[0].creado_por === USUARIO && ins.cuerpo[0].evento_id === null, 'se insertan 2 líneas en el calendario fijo');
  comprobar(ins && ins.auth === 'Bearer clave-de-servicio-falsa', 'usa la clave de servicio que le da Supabase');

  r = await llamar(pet('EventoIntent', { frase: 'cita dentista el martes a las 12' }));
  j = await r.json();
  const ev = peticiones.find((p) => p.metodo === 'POST' && p.tabla === 'eventos');
  comprobar(ev && ev.cuerpo[0].titulo === 'Dentista' && ev.cuerpo[0].tipo === 'compromiso' && ev.cuerpo[0].hora_inicio === '12:00' && ev.cuerpo[0].owner_id === USUARIO && ev.cuerpo[0].compartido === false, 'evento: ' + JSON.stringify(ev && ev.cuerpo[0]));
  comprobar(ev && /missing=default/.test(ev.prefer), 'el evento se inserta con missing=default (sin NULL en columnas con valor por defecto)');
  comprobar(/Guardado: cita Dentista/.test(j.response.outputSpeech.text) && j.response.shouldEndSession === false, 'dice lo guardado: ' + j.response.outputSpeech.text);

  r = await llamar(pet('DeshacerIntent', {}, j.sessionAttributes));
  const del = peticiones.find((p) => p.metodo === 'DELETE');
  comprobar(del && del.tabla === 'eventos' && del.query.includes(`espacio_id=eq.${ESPACIO}`) && /id=in\.\(.*id-/.test(decodeURIComponent(del.query)), 'deshacer borra solo ese evento, dentro del calendario fijo: ' + (del && decodeURIComponent(del.query)));

  r = await llamar({ ...pet('ComprarIntent', { articulo: 'leche' }), session: { application: { applicationId: 'amzn1.ask.skill.otra' } } });
  comprobar(r.status === 400, 'skill ajena → 400');
  r = await fetch(`${URLF}?s=${CLAVE_URL}`);
  comprobar(r.status === 405, 'GET → 405');
} finally {
  deno.kill(); bd.close();
}
if (fallos) { console.log('\nSalida de Deno:\n' + log); console.log(`\nRESULTADO: ${fallos} FALLOS`); process.exit(1); }
console.log('\nRESULTADO: TODO OK');
