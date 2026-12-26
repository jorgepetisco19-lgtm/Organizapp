// node tools/generar-alexa.mjs
// Junta js/util.js + js/frase.js + js/alexa.js en UN solo archivo (supabase/functions/alexa/index.ts), porque el editor de Supabase
// solo acepta un archivo. No se escribe a mano: si cambias algo en js/, vuelve a ejecutar este comando.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const leer = (r) => readFileSync(join(raiz, r), 'utf8');
const sinImportar = (t) => t.replace(/^import\s[^;]*?from\s+'[^']+';\r?\n/gm, '');
const sinExportar = (t) => t.replace(/^export\s+(?=(?:async\s+)?(?:function|const|let|class)\b)/gm, '');
const trozo = (nombre, t) => `// ===== ${nombre} =====\n${sinExportar(sinImportar(t)).trim()}\n`;

const cabecera = `// @ts-nocheck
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
`;

const cola = `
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
`;

const salida = cabecera + '\n' + trozo('util.js', leer('js/util.js')) + '\n' + trozo('frase.js', leer('js/frase.js')) + '\n' + trozo('alexa.js', leer('js/alexa.js')) + cola;
mkdirSync(join(raiz, 'supabase/functions/alexa'), { recursive: true });
writeFileSync(join(raiz, 'supabase/functions/alexa/index.ts'), salida);
console.log(`supabase/functions/alexa/index.ts generado (${salida.length} caracteres)`);
