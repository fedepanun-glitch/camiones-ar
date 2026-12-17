-- Peso del camión vacío (tara). Con él, la app arma la ruta con el peso real cuando el chofer va vacío
-- (puentes con límite de peso que vacío sí puede cruzar). Si falta, la app lo estima por la cantidad de ejes.
alter table public.camiones add column if not exists tara numeric;
alter table public.camiones drop constraint if exists camiones_tara_check;
alter table public.camiones add constraint camiones_tara_check check (tara is null or (tara >= 1 and tara <= peso));
comment on column public.camiones.tara is 'Peso del camión vacío (t). Si falta, la app lo estima por la cantidad de ejes.';
