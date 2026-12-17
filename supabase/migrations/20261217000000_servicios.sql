-- Servicios para camiones: estaciones de servicio (gasoil, AdBlue), paradores / áreas de descanso
-- y estacionamientos para camiones. Se traen de OpenStreetMap con la función "servicios" (una vez por semana).
-- Datos © colaboradores de OpenStreetMap, licencia ODbL.
create table if not exists public.servicios (
  id bigint generated always as identity primary key,
  osm_id text not null unique,
  tipo text not null check (tipo in ('combustible', 'parador', 'estacionamiento')),
  nombre text,
  marca text,
  lat double precision not null,
  lon double precision not null,
  gasoil boolean,          -- null = no se sabe (casi todas lo venden)
  adblue boolean,
  camiones boolean,        -- true = apta / pensada para camiones; false = OSM dice que no entran camiones
  dia_y_noche boolean,     -- abierta las 24 h
  horario text,
  ducha boolean,
  comida boolean,
  activo boolean not null default true,
  actualizado timestamptz not null default now()
);
create index if not exists servicios_activo on public.servicios (activo);

alter table public.servicios enable row level security;
drop policy if exists "ver servicios" on public.servicios;
create policy "ver servicios" on public.servicios for select to authenticated using (es_miembro());
grant select on public.servicios to authenticated;

-- Una vez por semana (lunes 4:17, hora de Argentina = 7:17 UTC) se actualiza desde OpenStreetMap
do $$ begin
  if not exists (select 1 from cron.job where jobname = 'servicios_osm') then
    perform cron.schedule('servicios_osm', '17 7 * * 1', $job$
      select net.http_post(
        url := 'https://ttfndzxsaoycmzsjycwe.supabase.co/functions/v1/servicios',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'x-cron-token', (select decrypted_secret from vault.decrypted_secrets where name = 'sitrack_cron_token')),
        body := '{}'::jsonb,
        timeout_milliseconds := 200000)
    $job$);
  end if;
end $$;
