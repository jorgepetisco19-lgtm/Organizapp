// @ts-nocheck
// Organizapp · función «alexa» de Supabase (Edge Function): la skill de Alexa de casa.
// ARCHIVO GENERADO por tools/generar-alexa.mjs a partir de js/util.js, js/frase.js y js/alexa.js: no lo edites a mano.
//
// Secretos que necesita (Supabase → Edge Functions → Secrets):
//   ALEXA_SECRET        clave larga que tú inventas; va al final de la dirección de la skill (?s=…)
//   ALEXA_SKILL_ID      el identificador de tu skill (amzn1.ask.skill.…), de la consola de Amazon
//   ALEXA_USER_ID       tu identificador de usuario de Organizapp (te lo da el SQL de la guía)
//   ALEXA_ESPACIO_ID    el identificador del calendario que compartes con tu pareja (idem)
//   ALEXA_COMPARTIDO    opcional: «1» para que lo que crea Alexa salga como «de todos»; vacío = tuyo
// SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY los pone Supabase solo; nadie tiene que verlos ni copiarlos.

// ===== util.js =====
// Funciones puras (fechas, repeticiones, CSV). No tocan la pantalla ni la base de datos,
// así se pueden probar solas con Node.

const FRANJAS = [
  { id: 'desayuno', nombre: 'Desayuno' },
  { id: 'media_manana', nombre: 'Media mañana' },
  { id: 'comida', nombre: 'Comida' },
  { id: 'merienda', nombre: 'Merienda' },
  { id: 'cena', nombre: 'Cena' },
];

const TIPOS = [
  { id: 'deporte', nombre: 'Deporte', icono: '🏃' },
  { id: 'plan', nombre: 'Plan', icono: '🎟️' },
  { id: 'tarea', nombre: 'Tarea', icono: '✅' },
  { id: 'compromiso', nombre: 'Cita', icono: '📌' },
];

const PALETA = ['#3b82f6', '#f97316', '#10b981', '#a855f7', '#ef4444', '#eab308', '#06b6d4', '#ec4899'];

const MS_DIA = 86400000;
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DIAS = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];

const pad = (n) => String(n).padStart(2, '0');

// Las fechas se manejan como texto "AAAA-MM-DD" y se calculan en UTC para que
// el cambio de hora (verano/invierno) nunca desplace un día.
function aUTC(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}
function deUTC(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
const sumarDias = (iso, n) => deUTC(aUTC(iso) + n * MS_DIA);
const diffDias = (a, b) => Math.round((aUTC(a) - aUTC(b)) / MS_DIA);
const diaSemana = (iso) => (new Date(aUTC(iso)).getUTCDay() + 6) % 7; // 0 = lunes
const inicioSemana = (iso) => sumarDias(iso, -diaSemana(iso));
const hoyISO = (ahora = new Date()) => `${ahora.getFullYear()}-${pad(ahora.getMonth() + 1)}-${pad(ahora.getDate())}`;
const finMes = (y, m) => deUTC(Date.UTC(y, m, 0)); // m = 1..12
const inicioMes = (y, m) => `${y}-${pad(m)}-01`;

function sumarMeses(y, m, n) {
  const t = y * 12 + (m - 1) + n;
  return { y: Math.floor(t / 12), m: (t % 12) + 1 };
}

// Semanas (de lunes a domingo) que cubren el mes
function rejillaMes(y, m) {
  const ini = inicioSemana(inicioMes(y, m));
  const fin = finMes(y, m);
  const semanas = Math.ceil((diffDias(fin, ini) + 1) / 7);
  return Array.from({ length: semanas }, (_, s) =>
    Array.from({ length: 7 }, (_, d) => sumarDias(ini, s * 7 + d)));
}

const nombreMes = (m) => MESES[m - 1];
const nombreDia = (i) => DIAS[i];
const nombreDiaCorto = (i) => DIAS[i].slice(0, 3);
function fechaLarga(iso) {
  const [, m, d] = iso.split('-').map(Number);
  return `${DIAS[diaSemana(iso)]} ${d} de ${MESES[m - 1]}`;
}
function fechaCorta(iso) {
  const [, m, d] = iso.split('-').map(Number);
  return `${d} ${MESES[m - 1].slice(0, 3)}`;
}
const hhmm = (t) => (t ? String(t).slice(0, 5) : '');
const esFechaISO = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && deUTC(aUTC(s)) === s;
const esHora = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s || '');

// ---------- eventos y repeticiones ----------

// Fechas en las que ocurre un evento dentro de [desde, hasta]
function ocurrencias(ev, desde, hasta) {
  if (!ev.repeticion) return ev.fecha >= desde && ev.fecha <= hasta ? [ev.fecha] : [];
  const fin = ev.repite_hasta && ev.repite_hasta < hasta ? ev.repite_hasta : hasta;
  const exc = new Set(ev.excepciones || []);
  const out = [];
  if (ev.dias_semana && ev.dias_semana.length) { // varios días a la semana: se mira día a día desde la fecha de inicio
    const dias = new Set(ev.dias_semana.map(Number));
    for (let d = ev.fecha > desde ? ev.fecha : desde; d <= fin; d = sumarDias(d, 1)) if (dias.has(diaSemana(d)) && !exc.has(d)) out.push(d);
    return out;
  }
  let f = ev.fecha;
  if (f < desde) f = sumarDias(f, Math.ceil(diffDias(desde, f) / 7) * 7);
  for (; f <= fin; f = sumarDias(f, 7)) if (!exc.has(f)) out.push(f);
  return out;
}

// Días de la semana elegidos para repetir (0 = lunes … 6 = domingo). Devuelve null si equivale a «el día de su fecha».
function normalizarDias(dias, fecha) {
  const u = [...new Set((dias || []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);
  return !u.length || (u.length === 1 && u[0] === diaSemana(fecha)) ? null : u;
}
const DIAS_CORTOS = ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom'];
// «cada semana» o «cada semana (lun, mié y vie)»
function descripcionRepeticion(ev) {
  const d = (ev.dias_semana || []).map(Number).filter((x) => x >= 0 && x <= 6);
  if (!d.length) return 'cada semana';
  const n = d.map((i) => DIAS_CORTOS[i]);
  return `cada semana (${n.length > 1 ? `${n.slice(0, -1).join(', ')} y ${n[n.length - 1]}` : n[0]})`;
}

// Días que dura un evento además del primero (0 = acaba el mismo día; 1 = acaba al día siguiente…)
const diasExtra = (ev) => Math.max(0, Number(ev && ev.dias_extra) || 0);
// Último día de la ocurrencia que empieza en «fecha»
const fechaFinDe = (ev, fecha) => sumarDias(fecha || ev.fecha, diasExtra(ev));

const minDe = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
// Qué parte de un evento de varios días se ve en un día concreto:
//  'unico' (acaba el mismo día), 'primero', 'medio' o 'ultimo'
// Tramo horario de esa parte dentro del día (en minutos), o null si ocupa «todo el día».
function tramoDia(x) {
  const hi = hhmm(x.ev.hora_inicio), hf = hhmm(x.ev.hora_fin);
  if (!hi) return null;
  if (x.parte === 'primero') return { a: minDe(hi), b: 1440 };
  if (x.parte === 'medio') return null;
  if (x.parte === 'ultimo') return hf ? { a: 0, b: minDe(hf) } : null;
  return { a: minDe(hi), b: hf ? minDe(hf) : null };
}
// Texto de la hora de una parte: «19:30–21:00», «22:00 →», «→ 06:00» o «Todo el día»
function textoHora(x) {
  const hi = hhmm(x.ev.hora_inicio), hf = hhmm(x.ev.hora_fin);
  if (!hi) return 'Todo el día';
  if (x.parte === 'primero') return `${hi} →`;
  if (x.parte === 'medio') return 'Todo el día';
  if (x.parte === 'ultimo') return hf ? `→ ${hf}` : 'Todo el día';
  return hi + (hf ? '–' + hf : '');
}

// Orden dentro de un día: primero los eventos sin hora (y los que vienen de ayer), luego por hora
function compararEventos(a, b) {
  const clave = (x) => { const t = tramoDia(x); return t ? `${String(Math.floor(t.a / 60)).padStart(2, '0')}:${String(t.a % 60).padStart(2, '0')}` : ''; };
  const ha = clave(a), hb = clave(b);
  if (ha !== hb) return ha < hb ? -1 : 1; // '' (sin hora) queda primero
  const t = (a.ev.titulo || '').localeCompare(b.ev.titulo || '', 'es');
  return t !== 0 ? t : String(a.ev.id).localeCompare(String(b.ev.id));
}

// Devuelve un Map día -> [{ev, fecha, dia, parte}] ordenado.
// «fecha» es el día en que EMPIEZA esa ocurrencia (sirve para identificarla: hechas, excepciones…) y «dia» el día en que se muestra.
function expandirEventos(eventos, desde, hasta) {
  const mapa = new Map();
  for (const ev of eventos) {
    const extra = diasExtra(ev);
    for (const fecha of ocurrencias(ev, sumarDias(desde, -extra), hasta)) {
      for (let k = 0; k <= extra; k++) {
        const dia = sumarDias(fecha, k);
        if (dia < desde || dia > hasta) continue;
        if (!mapa.has(dia)) mapa.set(dia, []);
        mapa.get(dia).push({ ev, fecha, dia, parte: extra === 0 ? 'unico' : k === 0 ? 'primero' : k === extra ? 'ultimo' : 'medio' });
      }
    }
  }
  for (const lista of mapa.values()) lista.sort(compararEventos);
  return mapa;
}

// ---------- menú ----------

const primeraLinea = (t) => String(t || '').split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
const lineasExtra = (t) => Math.max(0, String(t || '').split('\n').map((s) => s.trim()).filter(Boolean).length - 1);

// Repite un bloque de "n" semanas que empieza en "inicio" (lunes) hasta la fecha "hasta".
// "filas" son las franjas del bloque original. Devuelve solo las filas NUEVAS.
function repetirSemanas(filas, inicio, n, hasta) {
  const periodo = 7 * n;
  const finOrigen = sumarDias(inicio, periodo - 1);
  const porFecha = new Map();
  for (const f of filas) {
    if (!porFecha.has(f.fecha)) porFecha.set(f.fecha, []);
    porFecha.get(f.fecha).push(f);
  }
  const out = [];
  for (let d = sumarDias(finOrigen, 1); d <= hasta; d = sumarDias(d, 1)) {
    const k = ((diffDias(d, inicio) % periodo) + periodo) % periodo;
    for (const f of porFecha.get(sumarDias(inicio, k)) || []) out.push({ ...f, fecha: d });
  }
  return out;
}

// ---------- CSV ----------

function parseCSV(texto) {
  texto = String(texto).replace(/^﻿/, '');
  const primera = texto.split(/\r?\n/)[0] || '';
  const delim = primera.split(';').length > primera.split(',').length ? ';' : ',';
  const filas = [];
  let fila = [], campo = '', comillas = false;
  const cerrarFila = () => {
    fila.push(campo);
    campo = '';
    if (fila.length > 1 || fila[0] !== '') filas.push(fila);
    fila = [];
  };
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (comillas) {
      if (c === '"') {
        if (texto[i + 1] === '"') { campo += '"'; i++; } else comillas = false;
      } else campo += c;
    } else if (c === '"') comillas = true;
    else if (c === delim) { fila.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && texto[i + 1] === '\n') i++; cerrarFila(); }
    else campo += c;
  }
  if (campo !== '' || fila.length) cerrarFila();
  return filas;
}

const sinTildes = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
const clave = (s) => sinTildes(String(s || '').trim().toLowerCase()).replace(/\s+/g, '_');

function fechaDeCSV(s) {
  s = String(s || '').trim();
  if (esFechaISO(s)) return s;
  // Excel guarda las fechas como número de días desde el 30/12/1899
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const n = Math.floor(Number(s));
    if (n >= 36526 && n <= 73050) return sumarDias('1899-12-30', n); // años 2000-2099
  }
  const m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (m) {
    const iso = `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
    if (esFechaISO(iso)) return iso;
  }
  return null;
}

// Hora escrita a mano ("8:30", "08:30:00") o guardada por Excel (fracción del día: 0.354166…)
function horaDeCelda(s) {
  s = String(s || '').trim();
  if (!s) return '';
  if (/^\d+(\.\d+)?$/.test(s) && Number(s) < 1) {
    const min = Math.round(Number(s) * 1440) % 1440;
    return `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
  }
  const m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  return m ? `${pad(m[1])}:${m[2]}` : s;
}

// Lee la importación del menú desde un CSV (texto) o desde las filas de un Excel (lista de listas).
// Columnas: fecha, persona, franja, hora, texto
function leerImportacion(entrada) {
  const filas = Array.isArray(entrada) ? entrada : parseCSV(entrada);
  const errores = [];
  if (!filas.length) return { filas: [], errores: [{ linea: 0, motivo: 'El archivo está vacío' }], personas: [] };
  const cab = filas[0].map(clave);
  const col = (n) => cab.indexOf(n);
  const iF = col('fecha'), iP = col('persona'), iFr = col('franja'), iH = col('hora'), iT = col('texto');
  if ([iF, iP, iFr, iT].some((i) => i < 0)) {
    return { filas: [], errores: [{ linea: 1, motivo: 'Faltan columnas. Tienen que ser: fecha, persona, franja, hora, texto' }], personas: [] };
  }
  const franjasValidas = new Set(FRANJAS.map((f) => f.id));
  const out = [];
  for (let i = 1; i < filas.length; i++) {
    const r = filas[i];
    const fecha = fechaDeCSV(r[iF]);
    const persona = String(r[iP] || '').trim();
    const franja = clave(r[iFr]);
    const hora = iH >= 0 ? horaDeCelda(r[iH]) : '';
    const textoFila = String(r[iT] || '').replace(/\r/g, '').trim();
    if (!fecha) { errores.push({ linea: i + 1, motivo: 'Fecha no válida' }); continue; }
    if (!persona) { errores.push({ linea: i + 1, motivo: 'Falta la persona' }); continue; }
    if (!franjasValidas.has(franja)) { errores.push({ linea: i + 1, motivo: `Franja no válida: ${r[iFr]}` }); continue; }
    if (hora && !esHora(hora)) { errores.push({ linea: i + 1, motivo: `Hora no válida: ${hora}` }); continue; }
    if (!textoFila) continue; // franja vacía: se ignora
    out.push({ fecha, persona, franja, hora: hora || null, texto: textoFila.slice(0, 1000) });
  }
  return { filas: out, errores, personas: [...new Set(out.map((f) => f.persona))] };
}

// Plantilla del plan semanal: una fila por plato, con cantidades y trabajo previo. Los nombres de ejemplo no coinciden con nadie.
function plantillaPlanSemanal() {
  const dias = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
  return [
    {
      nombre: 'Plan semanal',
      anchos: [9, 12, 15, 8, 14, 38, 10, 9, 16],
      listas: [
        { columna: 1, valores: dias },
        { columna: 2, valores: FRANJAS.map((f) => f.nombre) },
        { columna: 7, valores: ['g', 'ml', 'ración', 'ud'] },
        { columna: 8, valores: ['Sí', 'No'] },
      ],
      filas: [
        ['Semana', 'Día', 'Momento', 'Hora', 'Persona', 'Plato', 'Cantidad', 'Unidad', 'Trabajo previo día anterior'],
        [1, 'Lunes', 'Desayuno', '08:30', 'Nombre 1', 'Overnight oats', 1, 'ración', 'Sí'],
        [1, 'Lunes', 'Desayuno', '09:00', 'Nombre 2', 'Tostada con tomate', 2, 'ud', 'No'],
        [1, 'Lunes', 'Comida', '14:00', 'Nombre 1', 'Lentejas', 350, 'g', 'Sí'],
        [1, 'Lunes', 'Comida', '14:00', 'Nombre 1', 'Fruta del tiempo', 1, 'ud', 'No'],
        [1, 'Lunes', 'Comida', '14:00', 'Nombre 2', 'Lentejas', 250, 'g', 'Sí'],
        [1, 'Martes', 'Cena', '21:30', 'Nombre 1', 'Tortilla francesa', 0.75, 'ración', 'No'],
        [2, 'Lunes', 'Comida', '14:00', 'Nombre 1', 'Arroz con pollo', 400, 'g', 'No'],
      ],
    },
    {
      nombre: 'Cómo rellenar',
      anchos: [105],
      filas: [
        ['Cómo rellenar el plan semanal'],
        ['Esta plantilla sirve para planes de varias semanas, con cantidades y avisos de preparación. Si solo quieres apuntar comidas con su fecha, usa la plantilla sencilla.'],
        ['1. Una fila por plato. Todas las filas con la misma semana, día, momento y persona se juntan en una sola comida. Puedes borrar las filas de ejemplo.'],
        ['2. Semana: 1, 2, 3… No hace falta poner fechas: al importar eliges con qué lunes empieza la primera semana.'],
        ['3. Día y Momento: elígelos de la lista (de lunes a domingo; desayuno, media mañana, comida, merienda o cena).'],
        ['4. Hora: opcional, por ejemplo 14:00. Si pones horas distintas en un mismo momento, la primera es la de la comida.'],
        ['5. Persona: el nombre de quien come. Puede haber una o varias personas, con los nombres que quieras. Al importar eliges quién es quién en la app.'],
        ['6. Plato, Cantidad y Unidad: por ejemplo «Lentejas · 350 g». En «ración» puedes poner 0,5 (media), 0,75 (tres cuartos), 1…'],
        ['7. Trabajo previo día anterior: pon Sí si ese plato hay que dejarlo hecho la víspera (overnight oats, marinar, guisos largos…). Al importar, la app puede crear una tarea el día anterior con la lista de platos.'],
        ['8. Guarda el archivo como Excel (.xlsx) y súbelo en Organizapp: Más → Importar menú.'],
      ],
    },
  ];
}

// ---------- plan semanal (hoja plana «Menú simple» de un plan de alimentación) ----------
// Una fila por semana, día, momento, persona y plato, con cantidad, unidad y «trabajo previo el día anterior» (Sí/No).
const DIAS_PLAN = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];
const afirmativo = (s) => ['si', 's', '1', 'x', 'true', 'verdadero', 'yes'].includes(clave(s));
const FRACCIONES = [[1 / 5, '1/5'], [1 / 4, '1/4'], [1 / 3, '1/3'], [2 / 5, '2/5'], [1 / 2, '1/2'], [3 / 5, '3/5'], [2 / 3, '2/3'], [3 / 4, '3/4'], [4 / 5, '4/5']];

function esPlanSemanal(filas) {
  if (!Array.isArray(filas) || !filas.length) return false;
  const c = filas[0].map(clave);
  return ['semana', 'dia', 'momento', 'persona', 'plato'].every((n) => c.includes(n));
}

function cantidadTexto(valor, unidad) {
  const c = Number(String(valor ?? '').replace(',', '.'));
  const u = String(unidad || '').trim();
  if (!Number.isFinite(c) || c <= 0) return u;
  if (clave(u) === 'racion') {
    const ent = Math.floor(c + 0.02), resto = c - ent;
    if (Math.abs(c - Math.round(c)) < 0.02) return `${Math.round(c)} ${Math.round(c) === 1 ? 'ración' : 'raciones'}`;
    const f = FRACCIONES.find(([v]) => Math.abs(resto - v) < 0.02);
    if (f) return ent ? `${ent} ${f[1]} raciones` : `${f[1]} ración`;
    return `${String(Math.round(c * 10) / 10).replace('.', ',')} raciones`;
  }
  const n = Math.abs(c - Math.round(c)) < 0.05 ? String(Math.round(c)) : String(Math.round(c * 10) / 10).replace('.', ',');
  return `${n} ${u}`.trim();
}

function leerPlanSemanal(filas) {
  const c = filas[0].map(clave);
  const ix = (n) => c.indexOf(n);
  const iPrevio = c.findIndex((x) => x.startsWith('trabajo_previo') || x === 'tarea' || x === 'previo');
  const [iS, iD, iM, iH, iP, iPl, iC, iU] = ['semana', 'dia', 'momento', 'hora', 'persona', 'plato', 'cantidad', 'unidad'].map(ix);
  const franjas = new Set(FRANJAS.map((f) => f.id));
  const out = [], errores = [];
  const nombres = new Map(); // «ana», «Ana » y «ANA» son la misma persona: se queda la primera forma escrita
  for (let i = 1; i < filas.length; i++) {
    const r = filas[i];
    if (!r || r.every((x) => String(x ?? '').trim() === '')) continue;
    const semana = parseInt(String(r[iS]).trim(), 10);
    const dia = DIAS_PLAN.indexOf(clave(r[iD]));
    const franja = clave(r[iM]);
    const hora = iH >= 0 ? horaDeCelda(r[iH]) : '';
    const personaCruda = String(r[iP] || '').replace(/\s+/g, ' ').trim();
    const kp = sinTildes(personaCruda.toLowerCase());
    if (personaCruda && !nombres.has(kp)) nombres.set(kp, personaCruda);
    const persona = nombres.get(kp) || '';
    const plato = String(r[iPl] || '').replace(/\s+/g, ' ').trim();
    if (!Number.isInteger(semana) || semana < 1) { errores.push({ linea: i + 1, motivo: 'Semana no válida' }); continue; }
    if (dia < 0) { errores.push({ linea: i + 1, motivo: `Día no válido: ${r[iD]}` }); continue; }
    if (!franjas.has(franja)) { errores.push({ linea: i + 1, motivo: `Momento no válido: ${r[iM]}` }); continue; }
    if (hora && !esHora(hora)) { errores.push({ linea: i + 1, motivo: `Hora no válida: ${hora}` }); continue; }
    if (!persona) { errores.push({ linea: i + 1, motivo: 'Falta la persona' }); continue; }
    if (!plato) continue;
    out.push({
      semana, dia, franja, hora: hora || null, persona, plato,
      cantidad: cantidadTexto(iC >= 0 ? r[iC] : '', iU >= 0 ? r[iU] : ''),
      previo: iPrevio >= 0 && afirmativo(r[iPrevio]),
    });
  }
  return {
    filas: out, errores,
    personas: [...new Set(out.map((f) => f.persona))],
    semanas: [...new Set(out.map((f) => f.semana))].sort((a, b) => a - b),
  };
}

const PREFIJO_PREPARAR = 'Preparar para mañana';

// Pone fechas al plan. `lunes` = lunes de la primera semana del archivo; `semanas` = las que se importan;
// `personas` = quiénes se importan (null = todas). Devuelve las comidas y las tareas de preparación del día anterior.
function planAFechas(plan, lunes, semanas, { personas = null, horaTarea = '21:00', hoy = null } = {}) {
  const base = plan.semanas[0];
  const elegidas = new Set(semanas);
  const grupos = new Map();
  const previos = new Map(); // fecha de la comida → platos que necesitan trabajo previo
  for (const f of plan.filas) {
    if (!elegidas.has(f.semana) || (personas && !personas.has(f.persona))) continue;
    const fecha = sumarDias(lunes, (f.semana - base) * 7 + f.dia);
    const k = `${fecha}|${f.franja}|${f.persona}`;
    if (!grupos.has(k)) grupos.set(k, { fecha, franja: f.franja, persona: f.persona, hora: f.hora, lineas: [] });
    const g = grupos.get(k);
    const linea = `${f.plato}${f.cantidad ? ' · ' + f.cantidad : ''}`;
    g.lineas.push(f.hora && g.hora && f.hora !== g.hora ? `${f.hora} ${linea}` : linea);
    if (f.previo) { if (!previos.has(fecha)) previos.set(fecha, []); previos.get(fecha).push(f); }
  }
  const filas = [...grupos.values()].map((g) => ({ fecha: g.fecha, persona: g.persona, franja: g.franja, hora: g.hora, texto: g.lineas.join('\n').slice(0, 1000) }));
  const tareas = [];
  let omitidas = 0;
  for (const [fecha, lista] of [...previos].sort((a, b) => a[0].localeCompare(b[0]))) {
    const dia = sumarDias(fecha, -1);
    if (hoy && dia < hoy) { omitidas++; continue; }
    const nombres = [...new Set(lista.map((f) => f.plato))];
    // título corto (cabe en cualquier vista); la lista completa de platos va en las notas
    const titulo = nombres.length === 1 ? `${PREFIJO_PREPARAR}: ${nombres[0]}`.slice(0, 120) : `${PREFIJO_PREPARAR} (${nombres.length} platos)`;
    const porPlato = new Map();
    for (const f of lista) {
      const k = `${f.franja}|${f.plato}`;
      if (!porPlato.has(k)) porPlato.set(k, { franja: FRANJAS.find((x) => x.id === f.franja).nombre, plato: f.plato, quien: [] });
      if (!porPlato.get(k).quien.includes(f.persona)) porPlato.get(k).quien.push(f.persona);
    }
    // cada plato es un paso de la tarea (se marca al dejarlo hecho)
    const lineas = [...porPlato.values()].map((p) => `${p.franja}: ${p.plato} (${p.quien.join(', ')})`.slice(0, 200)).slice(0, 100);
    tareas.push({ fecha: dia, hora: horaTarea, titulo, lineas });
  }
  return { filas, tareas, omitidas };
}

// Entrada: filas (de un .xlsx) o texto CSV. Devuelve { plan } si es la hoja plana de un plan semanal, o el resultado normal.
function analizarImportacion(entrada) {
  const filas = Array.isArray(entrada) ? entrada : parseCSV(entrada);
  return esPlanSemanal(filas) ? { plan: leerPlanSemanal(filas) } : leerImportacion(filas);
}

// ---------- color ----------
function colorSuave(hex, alfa = 0.18) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alfa})`;
}

// ---------- plantilla de importación (para generar el Excel) ----------
function plantillaMenu() {
  return [
    {
      nombre: 'Menú',
      anchos: [14, 14, 16, 8, 60],
      lista: { columna: 2, valores: FRANJAS.map((f) => f.nombre) },
      filas: [
        ['Fecha', 'Persona', 'Franja', 'Hora', 'Texto'],
        ['26/10/2026', 'Ejemplo', 'Desayuno', '08:30', 'Avena con leche\nFruta del tiempo'],
        ['26/10/2026', 'Ejemplo', 'Comida', '14:00', 'Lentejas con verduras\nEnsalada'],
        ['27/10/2026', 'Ejemplo', 'Cena', '21:30', 'Tortilla francesa y pan'],
      ],
    },
    {
      nombre: 'Cómo rellenar',
      anchos: [100],
      filas: [
        ['Cómo rellenar la plantilla'],
        ['1. Escribe cada comida en una fila de la hoja «Menú». Puedes borrar las filas de ejemplo (las de persona «Ejemplo» no se importan).'],
        ['2. Fecha: el día de la comida, por ejemplo 26/10/2026.'],
        ['3. Persona: el nombre de quien come. Si no coincide con el de la app, al importar podrás elegir quién es quién.'],
        ['4. Franja: elige de la lista (Desayuno, Media mañana, Comida, Merienda, Cena).'],
        ['5. Hora: opcional, por ejemplo 14:00.'],
        ['6. Texto: lo que se come. Puedes poner varias líneas en la misma celda (Alt + Intro en Excel).'],
        ['7. Guarda el archivo como Excel (.xlsx) y súbelo en Organizapp: Más → Importar menú.'],
      ],
    },
  ];
}

// ---------- calendario .ics (iCalendar) ----------
// Lee un archivo .ics y devuelve los eventos de hoy en adelante, ya en el formato de la app. Función pura (no toca pantalla ni red).
// Las repeticiones semanales pasan a ser una serie (con sus días); el resto (diaria, mensual, anual, cada N semanas)
// se convierte en fechas sueltas de los próximos meses. Lo que no se puede traducir se cuenta en «omitidos».
const LIMITES_ICS = { eventos: 500, dias: 120, porSerie: 60, diasEvento: 30 };

function desdoblarICS(texto) {
  const out = [];
  for (const l of String(texto).replace(/\r\n?/g, '\n').split('\n')) {
    if ((l.startsWith(' ') || l.startsWith('\t')) && out.length) out[out.length - 1] += l.slice(1);
    else if (l) out.push(l);
  }
  return out;
}
function propICS(linea) {
  let comillas = false, i = 0;
  for (; i < linea.length; i++) {
    const c = linea[i];
    if (c === '"') comillas = !comillas; else if (c === ':' && !comillas) break;
  }
  if (i >= linea.length) return null;
  const [nombre, ...ps] = linea.slice(0, i).split(';');
  const params = {};
  for (const p of ps) { const k = p.indexOf('='); if (k > 0) params[p.slice(0, k).toUpperCase()] = p.slice(k + 1).replace(/^"|"$/g, ''); }
  return { nombre: nombre.toUpperCase(), params, valor: linea.slice(i + 1) };
}
const desescaparICS = (s) => String(s).replace(/\\(.)/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));

function partesZona(ms, zona) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: zona || undefined, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute };
}
const aFechaHoraZona = (ms, zona) => {
  const p = partesZona(ms, zona);
  return { fecha: `${p.y}-${pad(p.mo)}-${pad(p.d)}`, hora: `${pad(p.h)}:${pad(p.mi)}` };
};
function zonaAUTC(y, mo, d, h, mi, tz) { // hora «de pared» en la zona tz → milisegundos UTC (lanza error si tz no existe)
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let res = guess;
  for (let i = 0; i < 2; i++) {
    const p = partesZona(res, tz);
    res = guess - (Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - res);
  }
  return res;
}
// «20261024», «20261024T200000», «20261024T180000Z», con TZID opcional. Devuelve { fecha, hora|null, todoElDia }
function fechaICS(valor, params, zona) {
  const v = String(valor).trim();
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (m) return { fecha: `${m[1]}-${m[2]}-${m[3]}`, hora: null, todoElDia: true };
  m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i.exec(v);
  if (!m) return null;
  const [y, mo, d, h, mi] = [+m[1], +m[2], +m[3], +m[4], +m[5]];
  if (m[7]) return { ...aFechaHoraZona(Date.UTC(y, mo - 1, d, h, mi), zona), todoElDia: false };
  if (params && params.TZID) {
    try { return { ...aFechaHoraZona(zonaAUTC(y, mo, d, h, mi, params.TZID), zona), todoElDia: false }; } catch { /* zona desconocida: se toma la hora tal cual */ }
  }
  return { fecha: `${m[1]}-${m[2]}-${m[3]}`, hora: `${m[4]}:${m[5]}`, todoElDia: false };
}
function textoLimpioICS(s) {
  return desescaparICS(s).replace(/<br\s*\/?>/gi, '\n').replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n').trim();
}

const DIAS_ICS = { MO: 0, TU: 1, WE: 2, TH: 3, FR: 4, SA: 5, SU: 6 };
function reglaICS(valor) {
  const r = {};
  for (const par of String(valor).split(';')) { const k = par.indexOf('='); if (k > 0) r[par.slice(0, k).toUpperCase()] = par.slice(k + 1); }
  return r;
}
// ¿Sabemos traducir esta regla de repetición?
function reglaSoportada(r, fecha) {
  const f = r.FREQ;
  const porDia = r.BYDAY ? r.BYDAY.split(',').map((s) => s.trim()) : [];
  if (porDia.some((x) => !(x in DIAS_ICS))) return false; // «el primer lunes del mes», etc.
  if (r.BYSETPOS || r.BYWEEKNO || r.BYYEARDAY || r.BYHOUR || r.BYMINUTE) return false;
  const [, m, d] = fecha.split('-').map(Number);
  if (f === 'DAILY' || f === 'WEEKLY') return !r.BYMONTHDAY && !r.BYMONTH;
  if (f === 'MONTHLY') return !porDia.length && !r.BYMONTH && (!r.BYMONTHDAY || Number(r.BYMONTHDAY) === d);
  if (f === 'YEARLY') return !porDia.length && (!r.BYMONTH || Number(r.BYMONTH) === m) && (!r.BYMONTHDAY || Number(r.BYMONTHDAY) === d);
  return false;
}
// Fechas en que ocurre (sin contar excepciones), en orden y sin fin: quien la use pone el límite.
function* instanciasICS(fecha, r) {
  const paso = Math.max(1, parseInt(r.INTERVAL, 10) || 1);
  const dias = r.BYDAY ? [...new Set(r.BYDAY.split(',').map((s) => DIAS_ICS[s.trim()]))].sort((a, b) => a - b) : null;
  const [y, m, d] = fecha.split('-').map(Number);
  if (r.FREQ === 'DAILY') {
    for (let k = 0; ; k++) { const x = sumarDias(fecha, k * paso); if (!dias || dias.includes(diaSemana(x))) yield x; }
  } else if (r.FREQ === 'WEEKLY') {
    const dd = dias && dias.length ? dias : [diaSemana(fecha)];
    const lunes = inicioSemana(fecha);
    for (let k = 0; ; k++) for (const di of dd) { const x = sumarDias(lunes, k * 7 * paso + di); if (x >= fecha) yield x; }
  } else if (r.FREQ === 'MONTHLY') {
    for (let k = 0; ; k++) {
      const t = y * 12 + (m - 1) + k * paso, yy = Math.floor(t / 12), mm = (t % 12) + 1;
      if (d <= new Date(Date.UTC(yy, mm, 0)).getUTCDate()) yield `${yy}-${pad(mm)}-${pad(d)}`;
    }
  } else if (r.FREQ === 'YEARLY') {
    for (let k = 0; ; k++) {
      const yy = y + k * paso;
      if (d <= new Date(Date.UTC(yy, m, 0)).getUTCDate()) yield `${yy}-${pad(m)}-${pad(d)}`;
    }
  }
}

function leerICS(texto, { desde = hoyISO(), zona } = {}) {
  const lineas = desdoblarICS(texto);
  const crudos = [];
  let actual = null;
  for (const l of lineas) {
    const u = l.toUpperCase();
    if (u === 'BEGIN:VEVENT') { actual = { props: [] }; continue; }
    if (u === 'END:VEVENT') { if (actual) crudos.push(actual); actual = null; continue; }
    if (actual) { const p = propICS(l); if (p) actual.props.push(p); }
  }
  const out = { eventos: [], omitidos: [], pasados: 0, truncado: false, encontrados: crudos.length };
  if (!lineas.some((l) => l.toUpperCase() === 'BEGIN:VCALENDAR')) return { ...out, error: 'Este archivo no parece un calendario .ics.' };

  // 1) cada VEVENT → un registro sencillo
  const regs = [];
  for (const c of crudos) {
    const una = (n) => c.props.find((p) => p.nombre === n);
    if ((una('STATUS')?.valor || '').toUpperCase() === 'CANCELLED') continue;
    const ini = una('DTSTART');
    const inicio = ini && fechaICS(ini.valor, ini.params, zona);
    const titulo = (textoLimpioICS(una('SUMMARY')?.valor || '').replace(/\s*\n\s*/g, ' ') || '(sin título)').slice(0, 120);
    if (!inicio) { out.omitidos.push({ titulo, motivo: 'sin fecha de inicio válida' }); continue; }
    let hora_fin = null, diasExtra = 0;
    const fin = una('DTEND') && fechaICS(una('DTEND').valor, una('DTEND').params, zona);
    if (fin) {
      const dif = diffDias(fin.fecha, inicio.fecha);
      if (inicio.todoElDia) diasExtra = Math.max(0, dif - 1); // en los de día completo, el fin del .ics no cuenta (es el día siguiente al último)
      else if (dif <= 0) { if (fin.hora && inicio.hora && fin.hora > inicio.hora) hora_fin = fin.hora; }
      else if (fin.hora && fin.hora !== '00:00') { diasExtra = dif; hora_fin = fin.hora; } // acaba otro día a una hora
      else diasExtra = dif - 1; // acaba justo a medianoche: el último día es el anterior
    }
    const lugar = una('LOCATION') ? textoLimpioICS(una('LOCATION').valor) : '';
    const desc = una('DESCRIPTION') ? textoLimpioICS(una('DESCRIPTION').valor) : '';
    const notas = [lugar ? `Lugar: ${lugar}` : '', desc].filter(Boolean).join('\n').slice(0, 1000) || null;
    const exd = [];
    for (const p of c.props.filter((x) => x.nombre === 'EXDATE')) for (const v of p.valor.split(',')) { const f = fechaICS(v, p.params, zona); if (f) exd.push(f.fecha); }
    const rid = una('RECURRENCE-ID') && fechaICS(una('RECURRENCE-ID').valor, una('RECURRENCE-ID').params, zona);
    regs.push({
      uid: una('UID')?.valor || '', titulo, fecha: inicio.fecha, hora_inicio: inicio.todoElDia ? null : inicio.hora, hora_fin, notas, diasExtra,
      regla: una('RRULE') ? reglaICS(una('RRULE').valor) : null, exd, rid: rid ? rid.fecha : null, zonaUntil: zona,
    });
  }
  // 2) una ocurrencia cambiada de una serie (RECURRENCE-ID) sustituye a la de la serie
  for (const r of regs.filter((x) => x.rid)) {
    const madre = regs.find((x) => !x.rid && x.uid && x.uid === r.uid);
    if (madre) madre.exd.push(r.rid);
  }

  const evs = [];
  const poner = (e) => evs.push({ uid: e.uid, notas: null, diasExtra: 0, excepciones: [], repeticion: null, dias_semana: null, repite_hasta: null, ...e });
  for (const r of regs) {
    const base = { uid: r.uid, titulo: r.titulo, hora_inicio: r.hora_inicio, hora_fin: r.hora_fin, notas: r.notas, diasExtra: r.diasExtra };
    if (r.diasExtra > LIMITES_ICS.diasEvento) { out.omitidos.push({ titulo: r.titulo, motivo: `dura más de ${LIMITES_ICS.diasEvento} días` }); continue; }
    if (!r.regla || r.rid) { // evento suelto
      if (sumarDias(r.fecha, r.diasExtra) < desde) { out.pasados++; continue; }
      poner({ ...base, fecha: r.fecha });
      continue;
    }
    const rg = r.regla;
    if (r.diasExtra > 6 && rg.FREQ === 'WEEKLY' && (parseInt(rg.INTERVAL, 10) || 1) === 1) { out.omitidos.push({ titulo: r.titulo, motivo: 'se repite cada semana y dura más de 6 días' }); continue; }
    if (!reglaSoportada(rg, r.fecha)) { out.omitidos.push({ titulo: r.titulo, motivo: 'repetición que la app no sabe hacer (por ejemplo, «el primer lunes de cada mes»)' }); continue; }
    const hastaUntil = rg.UNTIL ? (fechaICS(rg.UNTIL, {}, r.zonaUntil)?.fecha || null) : null;
    const cuenta = rg.COUNT ? parseInt(rg.COUNT, 10) : 0;
    const exd = new Set(r.exd);
    if (rg.FREQ === 'WEEKLY' && (parseInt(rg.INTERVAL, 10) || 1) === 1) {
      // serie semanal: se guarda como serie
      const dias = rg.BYDAY ? [...new Set(rg.BYDAY.split(',').map((s) => DIAS_ICS[s.trim()]))].sort((a, b) => a - b) : [diaSemana(r.fecha)];
      let ultima = null;
      if (cuenta) { let n = 0; for (const d of instanciasICS(r.fecha, rg)) { if (++n >= cuenta) { ultima = d; break; } if (n > 5000) break; } }
      const hasta = [hastaUntil, ultima].filter(Boolean).sort()[0] || null;
      if (hasta && hasta < desde) { out.pasados++; continue; }
      const tmp = { fecha: r.fecha, repeticion: 'semanal', dias_semana: dias, repite_hasta: hasta, excepciones: [] };
      let ini = r.fecha;
      if (r.fecha < desde) { const p = ocurrencias(tmp, desde, sumarDias(desde, 7))[0]; if (!p) { out.pasados++; continue; } ini = p; }
      poner({ ...base, fecha: ini, repeticion: 'semanal', dias_semana: normalizarDias(dias, ini), repite_hasta: hasta, excepciones: [...exd].filter((d) => d >= ini).sort() });
    } else {
      // el resto: fechas sueltas de los próximos meses
      const limite = sumarDias(desde, LIMITES_ICS.dias);
      const fechas = []; let n = 0, corta = false;
      for (const d of instanciasICS(r.fecha, rg)) {
        if (++n > 20000) break;
        if (cuenta && n > cuenta) break;
        if (hastaUntil && d > hastaUntil) break;
        if (d > limite) { corta = true; break; }
        if (d < desde || exd.has(d)) continue;
        if (fechas.length >= LIMITES_ICS.porSerie) { corta = true; break; }
        fechas.push(d);
      }
      if (!fechas.length) { out.pasados++; continue; }
      if (corta) out.truncado = true;
      poner({ ...base, fecha: fechas[0], fechas, expandido: true });
    }
  }
  evs.sort((a, b) => a.fecha.localeCompare(b.fecha) || String(a.hora_inicio || '').localeCompare(String(b.hora_inicio || '')) || a.titulo.localeCompare(b.titulo, 'es'));
  let total = 0;
  for (const e of evs) {
    const n = e.fechas ? e.fechas.length : 1;
    if (total + n > LIMITES_ICS.eventos) { out.truncado = true; continue; }
    total += n; out.eventos.push(e);
  }
  return out;
}

// ===== frase.js =====
// Organizapp · interpretar una frase («cita dentista el martes a las 12») y convertirla en los datos de un evento.
// Sin DOM y sin dependencias del navegador: se prueba con node y puede reutilizarse (p. ej. en una función de Supabase).
//
// Reglas (acordadas con Jorge):
//  · Tipo: solo si la frase EMPIEZA con «cita», «plan», «tarea» o «deporte» (tras «añade…», «apunta…», «una»…). Si no, «plan».
//  · Día: hoy, mañana, pasado mañana, «el martes» / «este martes» (el próximo que llegue), «el martes que viene» / «el próximo martes»
//    (el de la semana siguiente, de lunes a domingo), «el 25 de diciembre», «25/12», «el día 15», «en 3 días», «dentro de 2 semanas».
//    Sin día: hoy.
//  · Hora: «a las 12», «a las 17:30», «a las 8 y media de la noche», «de 17 a 18:30», «hasta las 19». Sin hora: evento sin hora.
//    Sin «de la mañana/tarde/noche»: de 1 a 6 se entiende de la tarde; de 7 a 12, tal cual.
//  · Lista de la compra: «añade leche, pan y huevos a la lista de la compra» (con orden al principio y «a/en la compra», o «lista de la compra: …»).
//  · Repetición: «todos los martes», «los lunes y miércoles», «cada viernes», «todos los días», «entre semana», «los fines de semana»,
//    «todas las semanas»; «hasta el 30 de noviembre» pone el fin. «Cada dos semanas», «cada mes»… no existen en la app: se avisa y no se repite.

const DIAS_N = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];
const MESES_N = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const NUM_PALABRA = { un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12 };
const PALABRAS_NUM = Object.keys(NUM_PALABRA).sort((a, b) => b.length - a.length).join('|');
const RE_DIA = `(lunes|martes|miercoles|jueves|viernes|sabado|domingo)s?`;
const RE_MES = `(${MESES_N.join('|')})`;
const RE_NUM = `(\\d{1,2}|(?:${PALABRAS_NUM})(?![a-z]))`;
const num = (s) => (/^\d+$/.test(s) ? Number(s) : NUM_PALABRA[s]);
const TIPO_POR_PALABRA = { cita: 'compromiso', plan: 'plan', tarea: 'tarea', deporte: 'deporte' };

// Quita acentos sin cambiar la longitud (así las posiciones coinciden con el texto original).
const sinAcentos = (s) => Array.from(s.normalize('NFC')).map((c) => (c.length > 1 ? c : c.normalize('NFD')[0].toLowerCase())).join('');

function hora24(h, m, periodo) {
  if (periodo === 'tarde') { if (h < 12) h += 12; }
  else if (periodo === 'noche') { if (h === 12) h = 0; else if (h >= 6 && h < 12) h += 12; } // «las 3 de la noche» = 03:00
  else if (periodo === 'madrugada') { if (h === 12) h = 0; }
  else if (!periodo && h >= 1 && h <= 6) h += 12; // sin indicar: «a las 5» = 17:00
  return `${pad(h)}:${pad(m)}`;
}
const valida = (h, m) => Number.isInteger(h) && Number.isInteger(m) && h >= 0 && h <= 23 && m >= 0 && m <= 59;

// ----- Lista de la compra: «añade leche, pan y huevos a la lista de la compra» -----
// Hace falta una orden al principio (añade, apunta, anota, pon, agrega, mete, incluye) y decir «a/en/de la compra» o «a la lista»,
// o empezar por «lista de la compra:». Así «hacer la compra el sábado» sigue siendo un evento.
const MAX_ARTICULOS = 20;
// Una lista de artículos separados por comas o «y» («leche, pan y huevos») → artículos limpios, sin repetidos.
function articulosDeTexto(resto) {
  const avisos = [];
  const trozos = resto.split(/\s*(?:,|;|\n)\s*|\s+y\s+/i).map((t) =>
    t.replace(/\bpor favor\b/ig, ' ').replace(/^(?:el|la|los|las)\s+/i, '').replace(/^[\s:.\-]+|[\s:.\-]+$/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const vistos = new Set(); const articulos = [];
  for (const t of trozos) {
    const clave = t.toLowerCase(); if (vistos.has(clave)) continue; vistos.add(clave);
    const x = t.slice(0, 200); articulos.push(x.charAt(0).toUpperCase() + x.slice(1));
  }
  if (articulos.length > MAX_ARTICULOS) { avisos.push(`Solo apunto ${MAX_ARTICULOS} artículos de una vez: el resto, en otra frase.`); articulos.length = MAX_ARTICULOS; }
  return { articulos, avisos };
}

function interpretarCompra(orig, n) {
  const verbo = /^(?:(?:por favor|oye|vale|venga)[ ,]+)?(?:a[nñ]ade|a[nñ]adir|apunta(?:me)?|anota(?:me)?|pon(?:me)?|agrega|agregar|mete|incluye)\b[ ,:]*/.exec(n);
  const prefijo = !verbo && /^lista\s+de\s+(?:la\s+)?compras?\b[ ,:]*/.exec(n);
  if (!verbo && !prefijo) return null;
  let resto;
  if (prefijo) resto = orig.slice(prefijo[0].length);
  else {
    const ini = verbo[0].length;
    const nr = n.slice(ini);
    const dest = /(?:\b(?:a|en|de|para)\s+(?:la|mi|nuestra)\s+(?:lista\s+(?:de\s+)?(?:la\s+|las\s+)?)?compras?\b|\b(?:a|en)\s+la\s+lista\b(?!\s+de\s+(?!la\s+compra)))[ ,:]*/.exec(nr);
    if (!dest) return null;
    resto = (orig.slice(ini, ini + dest.index) + ' ' + orig.slice(ini + dest.index + dest[0].length)).trim();
  }
  const { articulos, avisos } = articulosDeTexto(resto);
  return { accion: 'compra', ok: articulos.length > 0, sinTitulo: articulos.length === 0, articulos, avisos };
}

function interpretarFrase(texto, { hoy = hoyISO(), ahora = null } = {}) {
  const orig = String(texto || '').normalize('NFC').replace(/\s+/g, ' ').trim();
  const n = sinAcentos(orig);
  const compra = interpretarCompra(orig, n);
  if (compra) return compra;
  const usado = new Array(n.length).fill(false);
  const avisos = [];
  const libre = (i, f) => { for (let k = i; k < f; k++) if (usado[k]) return false; return true; };
  const tomar = (m) => { for (let k = m.index; k < m.index + m[0].length; k++) usado[k] = true; return m; };
  // Primera coincidencia de «re» que no pise lo ya usado
  const buscar = (re) => {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    let m;
    while ((m = g.exec(n))) { if (libre(m.index, m.index + m[0].length)) return m; if (m[0].length === 0) g.lastIndex++; }
    return null;
  };

  let tipo = 'plan';
  let fecha = null, sinDia = true, hora_inicio = null, hora_fin = null;
  let dias = null, repite_hasta = null, repeticion = null;

  // ----- 1) Órdenes del principio («añade una cita …») y tipo -----
  let m = /^(?:(?:por favor|oye|vale|venga)[ ,]+)?(?:a[nñ]ade|a[nñ]adir|apunta(?:me)?|anota(?:me)?|crea|crear|pon(?:me)?|agrega|agregar|registra|nuevo|nueva)\b[ ,:]*/.exec(n);
  if (m) tomar(m);
  const ini = m ? m[0].length : 0;
  const mt = /^(?:(?:un|una|el|la|mi)\s+)?(?:(?:nuevo|nueva)\s+)?(?:(?:evento|cosa)\s+(?:de\s+tipo\s+|tipo\s+)?)?(cita|plan|tarea|deporte)\b[ ,:]*/.exec(n.slice(ini));
  if (mt) { tipo = TIPO_POR_PALABRA[mt[1]]; for (let k = ini; k < ini + mt[0].length; k++) usado[k] = true; }

  // ----- 2) Horas -----
  const periodoDe = (p) => p || null;
  const RE_PER = '(?:\\s+(?:de|por|en)\\s+la\\s+(manana|tarde|noche|madrugada))?';
  const T = `${RE_NUM}(?:[:.h]([0-5]\\d))?`;
  const HH = '(?:\\s*h(?:oras?)?\\b)?';
  // rango «de 17 a 18:30», «de las 5 a las 6 de la tarde»
  m = buscar(new RegExp(`\\bde(?:\\s+las?)?\\s+${T}${HH}\\s+a(?:\\s+las?)?\\s+${T}${HH}${RE_PER}`));
  if (m) {
    const h1 = num(m[1]), m1 = m[2] ? Number(m[2]) : 0, h2 = num(m[3]), m2 = m[4] ? Number(m[4]) : 0, per = periodoDe(m[5]);
    if (valida(h1, m1) && valida(h2, m2)) { tomar(m); hora_inicio = hora24(h1, m1, per); hora_fin = hora24(h2, m2, per); }
  }
  // «y media / y cuarto / menos cuarto / en punto»
  if (!hora_inicio) {
    m = buscar(new RegExp(`\\ba\\s+las?\\s+${RE_NUM}\\s+(y\\s+media|y\\s+cuarto|menos\\s+cuarto|en\\s+punto)${RE_PER}`));
    if (m) {
      let h = num(m[1]); const ex = m[2].replace(/\s+/g, ' '); const per = periodoDe(m[3]);
      const mi = ex === 'y media' ? 30 : ex === 'y cuarto' ? 15 : ex === 'menos cuarto' ? 45 : 0;
      if (ex === 'menos cuarto') h -= 1;
      if (valida(h, mi)) { tomar(m); hora_inicio = hora24(h, mi, per); }
    }
  }
  // «a las 12», «a las 17:30», «a la 1», «a las 12h30»
  if (!hora_inicio) {
    m = buscar(new RegExp(`\\ba\\s+las?\\s+${T}${HH}${RE_PER}`));
    if (m) {
      const h = num(m[1]), mi = m[2] ? Number(m[2]) : 0, per = periodoDe(m[3]);
      if (valida(h, mi)) { tomar(m); hora_inicio = hora24(h, mi, per); }
    }
  }
  if (!hora_inicio) { // «12:30» o «12.30» sin «a las»
    m = buscar(/\b([01]?\d|2[0-3])[:.]([0-5]\d)\b(?!\/)/);
    if (m) { tomar(m); hora_inicio = hora24(Number(m[1]), Number(m[2]), null); }
  }
  if (!hora_inicio && (m = buscar(/\b(?:a|al)\s+mediodia\b/))) { tomar(m); hora_inicio = '12:00'; }
  // «hasta las 19»
  if (hora_inicio && !hora_fin) {
    m = buscar(new RegExp(`\\bhasta\\s+las?\\s+${T}${HH}${RE_PER}`));
    if (m) {
      const h = num(m[1]), mi = m[2] ? Number(m[2]) : 0, per = periodoDe(m[3]);
      if (valida(h, mi)) { tomar(m); hora_fin = hora24(h, mi, per); }
    }
  }
  if (hora_fin && hora_inicio && hora_fin <= hora_inicio) { // «a las 7 de la tarde hasta las 8»: el 8 es de la tarde también
    const [hh, mm] = hora_fin.split(':').map(Number);
    if (hh < 12) { const alt = `${pad(hh + 12)}:${pad(mm)}`; if (alt > hora_inicio) hora_fin = alt; }
  }
  if (hora_fin && hora_inicio && hora_fin <= hora_inicio) { avisos.push('La hora de fin es anterior a la de inicio: la he quitado.'); hora_fin = null; }

  // ----- 3) Repetición -----
  const listaDias = (txt) => { const out = []; const g = new RegExp(RE_DIA, 'g'); let q; while ((q = g.exec(txt))) out.push(DIAS_N.indexOf(q[1])); return out; };
  const DIAS_LISTA = `${RE_DIA}(?:\\s*(?:,|y|e)\\s*${RE_DIA})*`;
  if ((m = buscar(/\b(?:cada\s+(?:dos|tres|\d+)\s+(?:semanas|dias|meses)|cada\s+(?:quince\s+dias|quincena|mes|ano)|quincenalmente|quincenal|mensualmente|mensual|anualmente|anual)\b/))) {
    tomar(m); avisos.push(`Solo sé repetir cada semana: «${m[0].trim()}» lo he dejado sin repetir.`);
  } else if ((m = buscar(/\b(?:todos\s+los\s+dias|cada\s+dia|diariamente|a\s+diario)\b/))) { tomar(m); dias = [0, 1, 2, 3, 4, 5, 6]; }
  else if ((m = buscar(/\b(?:entre\s+semana|de\s+lunes\s+a\s+viernes)\b/))) { tomar(m); dias = [0, 1, 2, 3, 4]; }
  else if ((m = buscar(/\b(?:todos\s+)?los\s+(?:fines?\s+de\s+semana|findes?)\b/))) { tomar(m); dias = [5, 6]; }
  else if ((m = buscar(new RegExp(`\\b(?:todos\\s+los|todas\\s+las|cada|los)\\s+${DIAS_LISTA}`)))) {
    tomar(m); dias = [...new Set(listaDias(m[0]))].sort((a, b) => a - b);
  } else if ((m = buscar(/\b(?:todas\s+las\s+semanas|cada\s+semana|semanalmente)\b/))) { tomar(m); repeticion = 'semanal'; }
  if (dias) repeticion = 'semanal';

  // ----- 4) Fechas -----
  const anoDe = (d, mes) => { // este año o el siguiente si ya pasó
    const y = Number(hoy.slice(0, 4));
    let f = `${y}-${pad(mes)}-${pad(d)}`;
    if (esFechaISO(f) && f < hoy) f = `${y + 1}-${pad(mes)}-${pad(d)}`;
    return f;
  };
  // dia, mes (número o nombre), año (opcional)
  const fechaDe = (dia, mes, anio) => {
    const d = Number(dia); const mm = /^\d+$/.test(mes) ? Number(mes) : MESES_N.indexOf(mes) + 1;
    const f = anio ? `${Number(anio.length === 2 ? '20' + anio : anio)}-${pad(mm)}-${pad(d)}` : anoDe(d, mm);
    return esFechaISO(f) ? f : null;
  };
  if (repeticion) { // «hasta el 30 de noviembre» / «hasta el 30/11»
    m = buscar(new RegExp(`\\bhasta\\s+(?:el\\s+)?(\\d{1,2})\\s+de\\s+${RE_MES}(?:\\s+de\\s+(\\d{4}))?`));
    if (m) { const f = fechaDe(m[1], m[2], m[3]); if (f) { tomar(m); repite_hasta = f; } }
    else if ((m = buscar(/\bhasta\s+(?:el\s+)?(\d{1,2})[\/-](\d{1,2})(?:[\/-](\d{2,4}))?\b/))) {
      const f = fechaDe(m[1], m[2], m[3]); if (f) { tomar(m); repite_hasta = f; }
    }
  }
  const poner = (f) => { fecha = f; sinDia = false; };
  if ((m = buscar(new RegExp(`\\b(?:el\\s+(?:dia\\s+)?)?(\\d{1,2})\\s+de\\s+${RE_MES}(?:\\s+de\\s+(\\d{4}))?`)))) { // «25 de diciembre»
    const f = fechaDe(m[1], m[2], m[3]); if (f) { tomar(m); poner(f); }
  }
  if (!fecha && (m = buscar(/\b(?:el\s+(?:dia\s+)?)?(\d{1,2})[\/-](\d{1,2})(?:[\/-](\d{2,4}))?\b/))) { // «25/12»
    const f = fechaDe(m[1], m[2], m[3]); if (f) { tomar(m); poner(f); }
  }
  if (!fecha && (m = buscar(/\bel\s+dia\s+(\d{1,2})\b/))) { // «el día 15»: de este mes o, si ya pasó, del siguiente
    const d = Number(m[1]); let y = Number(hoy.slice(0, 4)), mes = Number(hoy.slice(5, 7));
    let f = `${y}-${pad(mes)}-${pad(d)}`;
    if (esFechaISO(f) && f < hoy) { mes += 1; if (mes > 12) { mes = 1; y += 1; } f = `${y}-${pad(mes)}-${pad(d)}`; }
    if (esFechaISO(f)) { tomar(m); poner(f); }
  }
  if (!fecha && (m = buscar(/\b(?:hoy|esta\s+(?:tarde|noche|manana|madrugada))\b/))) { tomar(m); poner(hoy); }
  if (!fecha && (m = buscar(/\bpasado\s+manana\b/))) { tomar(m); poner(sumarDias(hoy, 2)); }
  if (!fecha && (m = buscar(/(?<!\bla )\bmanana\b/))) { tomar(m); poner(sumarDias(hoy, 1)); }
  if (!fecha && (m = buscar(new RegExp(`\\b(?:dentro\\s+de|en)\\s+${RE_NUM}\\s+(dias?|semanas?)\\b`)))) {
    const c = num(m[1]); if (c >= 1 && c <= 400) { tomar(m); poner(sumarDias(hoy, m[2].startsWith('semana') ? c * 7 : c)); }
  }
  // Día de la semana suelto (sin repetir): «el martes», «este martes», «el martes que viene», «el próximo martes»
  if (!fecha && !dias) {
    m = buscar(new RegExp(`\\b(?:(?:el|este|proximo|el\\s+proximo)\\s+)?${RE_DIA}(?:\\s+(?:que\\s+viene|proximo))?(?:\\s+de\\s+la\\s+semana\\s+que\\s+viene)?`));
    if (m) {
      const idx = DIAS_N.indexOf(m[1]); const t = m[0];
      let f;
      if (/que viene|proximo/.test(t)) f = sumarDias(inicioSemana(hoy), 7 + idx); // el de la semana siguiente (lunes a domingo)
      else if (/\beste\b/.test(t)) f = sumarDias(hoy, (idx - diaSemana(hoy) + 7) % 7); // «este martes»: hoy si es martes
      else { const d = (idx - diaSemana(hoy) + 7) % 7; f = sumarDias(hoy, d === 0 ? 7 : d); } // «el martes»: el próximo que llegue
      tomar(m); poner(f);
    }
  }
  // Con repetición: empieza en el primer día elegido que quede por delante (hoy solo si hay hora y aún no ha pasado)
  if (repeticion) {
    if (!fecha) {
      let f = hora_inicio && ahora && hora_inicio > ahora ? hoy : sumarDias(hoy, 1);
      if (dias) while (!dias.includes(diaSemana(f))) f = sumarDias(f, 1);
      fecha = f;
    } else if (dias && !dias.includes(diaSemana(fecha))) {
      let f = fecha; while (!dias.includes(diaSemana(f))) f = sumarDias(f, 1);
      fecha = f;
    }
  }
  if (!fecha) fecha = hoy;
  if (repite_hasta && repite_hasta < fecha) { avisos.push('«Hasta» es anterior al primer día: lo he quitado.'); repite_hasta = null; }

  // ----- 5) Título: lo que queda -----
  let titulo = '';
  for (let i = 0; i < orig.length; i++) titulo += usado[i] ? ' ' : orig[i];
  titulo = titulo.replace(/\s+/g, ' ').trim();
  const PAL = '(?:tengo|tenemos|tendre|hay|quiero|quedo|he\\s+quedado|que|con|de|del|para|a|al|el|la|los|las|un|una|y|e|en|por|o|desde)';
  // (el \b de JavaScript no entiende las letras con acento, así que se usan límites con letras Unicode)
  const B = '(?<![\\p{L}\\p{N}])', E = '(?![\\p{L}\\p{N}])';
  const CONECT = new RegExp(`^(?:${PAL}${E}[\\s,:;.-]*)+`, 'iu');
  const CONECT_FIN = new RegExp(`[\\s,:;.-]*(?:${B}${PAL}${E}[\\s,:;.-]*)+$`, 'iu');
  for (let i = 0; i < 4; i++) {
    const s = titulo.replace(/^[\s,:;.-]+/, '').replace(/^(?:tengo\s+que|hay\s+que|tenemos\s+que)\s+/i, '').replace(CONECT, '').replace(CONECT_FIN, '').replace(/[\s,:;.-]+$/, '');
    if (s === titulo) break;
    titulo = s;
  }
  titulo = titulo.replace(/\s+/g, ' ').trim();
  if (titulo) titulo = titulo.charAt(0).toUpperCase() + titulo.slice(1);
  if (titulo.length > 120) { titulo = titulo.slice(0, 120).trim(); avisos.push('El título era muy largo: lo he cortado.'); }

  return {
    accion: 'evento', ok: !!titulo, sinTitulo: !titulo, sinDia,
    tipo, titulo, fecha, hora_inicio, hora_fin,
    repeticion,
    dias: repeticion ? (dias || [diaSemana(fecha)]) : null, // todos los días elegidos
    dias_semana: repeticion ? normalizarDias(dias || [diaSemana(fecha)], fecha) : null, // como se guarda (null = el día de la fecha)
    repite_hasta: repeticion ? repite_hasta : null,
    avisos,
  };
}

// ===== alexa.js =====
// Skill de Alexa de Organizapp: la lógica, sin red ni pantalla (se prueba sola con Node).
// La Edge Function `supabase/functions/alexa/index.ts` se genera con `node tools/generar-alexa.mjs` juntando este archivo,
// js/frase.js y js/util.js en uno solo (el editor de Supabase solo acepta un archivo).
//
// Qué hace:
//  · «añade leche y pan» → líneas en la lista de la compra del calendario fijo (un artículo por «y» o coma).
//  · «crea cita dentista el martes a las 12» → evento del usuario fijo en el calendario fijo (mismo intérprete que la caja de frases).
//  · Si falta el día pregunta «¿Para qué día?». «deshaz» quita lo último. Siempre dice en voz alta lo que ha guardado.

const ZONA_ALEXA = 'Europe/Madrid';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIPO_VOZ = { plan: 'plan', compromiso: 'cita', tarea: 'tarea', deporte: 'deporte' };
const DIAS_PLURAL = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados', 'domingos'];
const AYUDA = 'Puedes decir, por ejemplo: añade leche y pan, o: crea cita dentista el martes a las 12.';

const encoder = new TextEncoder();
// Comparación que no se corta al primer carácter distinto (para no dar pistas sobre la clave)
function iguales(a, b) {
  const x = encoder.encode(String(a)), y = encoder.encode(String(b));
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] || 0) ^ (y[i] || 0);
  return d === 0;
}

// Fecha y hora de ahora en España (la función corre en UTC)
function fechaHoraEn(ms, zona = ZONA_ALEXA) {
  const partes = new Intl.DateTimeFormat('en-GB', { timeZone: zona, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
  const g = (t) => partes.find((x) => x.type === t).value;
  return { hoy: `${g('year')}-${g('month')}-${g('day')}`, ahora: `${g('hour')}:${g('minute')}` };
}

// Lee la configuración de los secretos de Supabase. Devuelve { config } o { error } (sin revelar nada más que lo que falta).
function leerConfig(env) {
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
function validarPeticion(c, config, ahoraMs = Date.now()) {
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
async function manejar(c, { config, db, ahoraMs = Date.now() }) {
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
function crearDb(sb, espacioId) {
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
async function atender(req, { env, crearCliente, ahoraMs = Date.now() }) {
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

// ===== servidor =====
let clienteBD = null;
Deno.serve((req) => atender(req, {
  env: (k) => Deno.env.get(k),
  crearCliente: async () => {
    if (clienteBD) return clienteBD;
    const { createClient } = await import('npm:@supabase/supabase-js@2');
    clienteBD = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
    return clienteBD;
  },
}));
