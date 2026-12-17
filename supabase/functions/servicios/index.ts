// Camiones AR — función "servicios".
// Trae de OpenStreetMap las estaciones de servicio, paradores / áreas de descanso y estacionamientos para camiones
// de Argentina y los guarda en la tabla "servicios". La dispara el cron semanal o el dueño / un administrador.
// Datos © colaboradores de OpenStreetMap, licencia ODbL.
import { createClient } from 'npm:@supabase/supabase-js@2.110.0';

const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
// Solo dentro de Argentina (el rectángulo también agarraba Chile, Uruguay, Paraguay y Brasil)
const QUERY = `[out:json][timeout:170];
area["ISO3166-1"="AR"][admin_level=2]->.ar;
(
  nwr["amenity"="fuel"](area.ar);
  nwr["highway"~"^(services|rest_area)$"](area.ar);
  nwr["amenity"~"^(parking|parking_space)$"]["hgv"~"^(yes|designated)$"](area.ar);
  nwr["amenity"="truck_stop"](area.ar);
);
out center tags;`;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

const dentro = (lat: number, lon: number) => lat >= -56 && lat <= -21 && lon >= -74 && lon <= -53;
// "yes" → true, "no" → false, otra cosa → null
const sino = (v?: string) => v == null ? null : /^(yes|designated|only|\d+)$/i.test(v) ? true : /^no$/i.test(v) ? false : null;
const alguno = (...vs: (boolean | null)[]) => vs.includes(true) ? true : vs.includes(false) ? false : null;
const recortar = (s?: string, n = 80) => s ? s.trim().slice(0, n) || null : null;

type El = { type: string; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> };
export function convertir(elements: El[]) {
  const out = new Map<string, Record<string, unknown>>();
  for (const e of elements) {
    const t = e.tags || {};
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
    if (lat == null || lon == null || !dentro(lat, lon)) continue;
    if (t.access === 'private' || t.access === 'no') continue;
    let tipo: string;
    if (t.amenity === 'fuel') tipo = 'combustible';
    else if (t.highway === 'services' || t.highway === 'rest_area' || t.amenity === 'truck_stop') tipo = 'parador';
    else tipo = 'estacionamiento';
    // Solo combustible para barcos / aviones: no sirve
    if (tipo === 'combustible' && (t.waterway === 'fuel' || (t['fuel:avgas'] === 'yes' && !t['fuel:diesel']))) continue;
    const hgv = sino(t.hgv);
    const camiones = tipo === 'estacionamiento' || t.amenity === 'truck_stop' ? true
      : alguno(hgv, sino(t['fuel:HGV_diesel']), sino(t['parking:hgv']), sino(t['capacity:hgv']));
    const gasoil = alguno(sino(t['fuel:diesel']), sino(t['fuel:HGV_diesel']), sino(t['fuel:GTL_diesel']), sino(t['fuel:biodiesel']));
    const adblue = sino(t['fuel:adblue']) ?? sino(t.adblue) ?? sino(t['fuel:def']);
    const horario = recortar(t.opening_hours, 120);
    const nombre = recortar(t.name) ?? recortar(t['name:es']);
    const marca = recortar(t.brand, 40) ?? (tipo === 'combustible' ? recortar(t.operator, 40) : null);
    out.set(e.type[0] + e.id, {
      osm_id: e.type[0] + e.id, tipo, nombre, marca,
      lat: +lat.toFixed(6), lon: +lon.toFixed(6),
      gasoil, adblue, camiones,
      dia_y_noche: horario ? /^24\/7$|^Mo-Su 00:00-24:00$/i.test(horario.trim()) : null,
      horario, ducha: sino(t.shower), comida: alguno(sino(t.food), sino(t.restaurant), t.shop === 'convenience' ? true : null),
      activo: true, actualizado: new Date().toISOString(),
      _area: t.highway === 'services',
    });
  }
  // En OpenStreetMap muchas estaciones de servicio están dibujadas dos veces: el surtidor y el "área de servicio"
  // alrededor. El área que tiene una estación a menos de 150 m es la misma: se queda solo la estación.
  const celda = (lat: number, lon: number) => `${Math.floor(lat / 0.002)}|${Math.floor(lon / 0.002)}`;
  const grilla = new Map<string, { lat: number; lon: number }[]>();
  for (const f of out.values()) if (f.tipo === 'combustible') {
    const k = celda(f.lat as number, f.lon as number); if (!grilla.has(k)) grilla.set(k, []); grilla.get(k)!.push(f as { lat: number; lon: number });
  }
  const cerca = (lat: number, lon: number) => {
    const [a, b] = celda(lat, lon).split('|').map(Number);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const p of grilla.get(`${a + i}|${b + j}`) || []) {
      const dy = (p.lat - lat) * 111320, dx = (p.lon - lon) * 111320 * Math.cos(lat * Math.PI / 180);
      if (dx * dx + dy * dy < 150 * 150) return true;
    }
    return false;
  };
  return [...out.values()].filter(f => !(f._area && cerca(f.lat as number, f.lon as number))).map(({ _area, ...f }) => f);
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Método no permitido' }, 405);
  let ok = false;
  const cron = req.headers.get('x-cron-token') || '';
  if (cron) { const { data: tok } = await admin.rpc('sitrack_token'); ok = !!tok && cron === tok; }
  else {
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: who } = token ? await admin.auth.getUser(token) : { data: null };
    if (who?.user) { const { data: yo } = await admin.from('perfiles').select('rol, solo_lectura').eq('id', who.user.id).maybeSingle(); ok = (yo?.rol === 'dueno' || yo?.rol === 'admin') && !yo?.solo_lectura; }
  }
  if (!ok) return json({ error: 'No autorizado' }, 401);

  // 1) Pedir a OpenStreetMap (Overpass)
  let datos: { elements?: El[] } | null = null, ultimoError = '';
  for (const url of OVERPASS) {
    try {
      const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: QUERY }), signal: AbortSignal.timeout(180000),
        headers: { 'User-Agent': 'CamionesAR/1.0 (gestion de flota)' } });
      if (!r.ok) { ultimoError = `OpenStreetMap respondió ${r.status}`; await r.body?.cancel(); continue; }
      datos = await r.json(); break;
    } catch (e) { ultimoError = 'OpenStreetMap no respondió (' + (e as Error).message + ')'; }
  }
  if (!datos?.elements) return json({ error: ultimoError || 'OpenStreetMap no respondió' }, 502);

  // 2) Guardar
  const filas = convertir(datos.elements);
  if (filas.length < 500) return json({ error: `OpenStreetMap devolvió muy pocos (${filas.length}); no se toca nada.` }, 502);
  for (let i = 0; i < filas.length; i += 500) {
    const { error } = await admin.from('servicios').upsert(filas.slice(i, i + 500), { onConflict: 'osm_id' });
    if (error) return json({ error: 'No se pudieron guardar: ' + error.message }, 500);
  }
  // Los que ya no están en OpenStreetMap se desactivan
  const vigentes = new Set(filas.map(f => f.osm_id as string));
  const viejas: { id: number; osm_id: string }[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await admin.from('servicios').select('id, osm_id').eq('activo', true).order('id').range(from, from + 999);
    viejas.push(...(data || [])); if (!data || data.length < 1000) break;
  }
  const bajas = viejas.filter(v => !vigentes.has(v.osm_id)).map(v => v.id);
  for (let i = 0; i < bajas.length; i += 500) await admin.from('servicios').update({ activo: false }).in('id', bajas.slice(i, i + 500));

  const cuenta = (k: string, v: unknown) => filas.filter(f => f[k] === v).length;
  return json({ ok: true, total: filas.length, combustible: cuenta('tipo', 'combustible'), paradores: cuenta('tipo', 'parador'),
    estacionamientos: cuenta('tipo', 'estacionamiento'), adblue: cuenta('adblue', true), aptasCamiones: cuenta('camiones', true), desactivadas: bajas.length });
});
