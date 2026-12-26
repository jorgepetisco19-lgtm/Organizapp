-- Organizapp · Alexa: SOLO LEE, no cambia nada. Ejecútala en Supabase → SQL Editor.
-- Enseña, para cada persona y calendario, los dos identificadores que necesita la skill de Alexa
-- (ALEXA_USER_ID = tu_user_id, ALEXA_ESPACIO_ID = calendario_id). Elige la fila con TU nombre
-- y el calendario que compartes con tu pareja («con» te dice quién más está en él).
select
  p.nombre                                  as tu_nombre,
  p.id                                      as tu_user_id,
  e.nombre                                  as calendario,
  e.id                                      as calendario_id,
  coalesce((select string_agg(p2.nombre, ', ' order by p2.nombre)
            from public.miembros m2 join public.perfiles p2 on p2.id = m2.user_id
            where m2.espacio_id = e.id and m2.user_id <> p.id), '(nadie más)') as con
from public.miembros m
join public.perfiles p on p.id = m.user_id
join public.espacios e on e.id = m.espacio_id
order by p.nombre, e.creado;
