# Alexa de casa · cómo se monta (coste cero)

Qué hace: «Alexa, abre organizador casero» → «añade leche y pan» (lista de la compra) o «crea cita dentista el martes a las 12»
(evento tuyo, en el calendario que compartes con tu pareja). Si falta el día, pregunta «¿Para qué día?». «Deshaz» quita lo último.

Piezas: skill de Alexa (modo desarrollo, solo tu cuenta) → función `alexa` de Supabase (`supabase/functions/alexa/index.ts`, generada con
`node tools/generar-alexa.mjs` desde `js/frase.js`, `js/util.js` y `js/alexa.js`) → tu base de datos.

## Pasos
1. Supabase → SQL Editor: ejecuta `sql/consulta_ids_alexa.sql` (solo lee). Apunta TU `tu_user_id` y el `calendario_id` del calendario con tu pareja.
2. Supabase → SQL Editor: `select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') as clave_alexa;` y apunta la clave. No la pegues en el chat.
3. Supabase → Edge Functions → Deploy a new function → Via Editor → nombre `alexa` → pega TODO `supabase/functions/alexa/index.ts` → Deploy. Desactiva «Verify JWT» (como en `notificar`).
4. Supabase → Edge Functions → Secrets: `ALEXA_SECRET` (la clave), `ALEXA_USER_ID`, `ALEXA_ESPACIO_ID`. Opcional `ALEXA_COMPARTIDO` = `1` para que lo de Alexa salga «de todos».
5. developer.amazon.com/alexa/console/ask → Create Skill → nombre «Organizapp casa», idioma «Spanish (ES)», Other → Custom → Provision your own → Start from Scratch.
6. Build → Interaction Model → JSON Editor → pega `alexa/modelo-es-ES.json` → Save Model → Build Model.
7. Build → Endpoint → HTTPS → Default Region: `https://<tu-proyecto>.supabase.co/functions/v1/alexa?s=LA_CLAVE` y, en el desplegable, «My development endpoint is a sub-domain of a domain that has a wildcard certificate from a certificate authority» → Save. Copia el «Skill ID».
   Si la consola rechaza el «?», usa `https://<tu-proyecto>.supabase.co/functions/v1/alexa/LA_CLAVE`.
8. Supabase → Secrets: `ALEXA_SKILL_ID` = el Skill ID.
9. Consola de Amazon → Test → «Development»: `abre organizador casero`, `añade leche y pan`, `crea cita dentista el martes a las 12`.
10. En el Echo (misma cuenta de Amazon): «Alexa, abre organizador casero».

## Límites conocidos
- No avisa por notificación al otro móvil: los avisos push solo saltan cuando el cambio lo hace una persona con la app abierta (la base de datos no sabe quién es Alexa). Sí lo ve en la app y recibe el aviso local de 30 min antes.
- No comprueba la firma digital de Amazon: protege la clave de la dirección, el identificador de la skill y la hora de la petición.
- La voz pasa por Amazon (su historial se puede borrar en la app Alexa). Organizapp solo recibe el texto.
