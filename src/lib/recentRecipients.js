// ¿Quiénes ya recibieron una campaña en un rango de fechas?
//
// Sirve para no saturar clientes: el frontend manda los teléfonos y correos
// de los contactos filtrados y un rango (desde/hasta), y se le devuelve
// cuáles ya recibieron algo (cualquier canal) en ese rango, según la tabla
// `messages` (envíos reales aceptados por el proveedor).
//
// Cruce:
//   - Teléfono: últimos 10 dígitos (así "573001234567", "+57 300 123 4567"
//     y "3001234567" son el mismo número).
//   - Correo: en minúsculas, y también la versión corregida por el
//     validador (lo que de verdad se envió: josé@gmial.com → jose@gmail.com).

const { classifyEmail } = require("./email");

const MAX_ITEMS = 100000;
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;
// Colombia (America/Bogota) es UTC-5 todo el año, sin horario de verano.
const OFFSET_BOGOTA = "-05:00";

function phoneKey(raw) {
  const digits = String(raw == null ? "" : raw).replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(-10) : "";
}

function emailKeys(raw) {
  const base = String(raw == null ? "" : raw).trim().toLowerCase();
  if (!base) return [];
  const keys = new Set([base]);
  const r = classifyEmail(base);
  if (r.email) keys.add(r.email);
  return [...keys];
}

/**
 * Convierte "YYYY-MM-DD" (días de Colombia, ambos incluidos) a un intervalo
 * [desde, hasta) en instantes UTC. Devuelve { error } si no es válido.
 */
function parseRange(from, to) {
  if (!FECHA_RE.test(String(from || "")) || !FECHA_RE.test(String(to || ""))) {
    return { error: "Fechas inválidas: usa from y to con formato YYYY-MM-DD." };
  }
  const desde = new Date(`${from}T00:00:00${OFFSET_BOGOTA}`);
  const hastaDia = new Date(`${to}T00:00:00${OFFSET_BOGOTA}`);
  if (Number.isNaN(desde.getTime()) || Number.isNaN(hastaDia.getTime())) {
    return { error: "Fechas inválidas." };
  }
  if (desde > hastaDia) return { error: "La fecha 'desde' es posterior a 'hasta'." };
  const hasta = new Date(hastaDia.getTime() + 24 * 60 * 60 * 1000);
  return { desde, hasta };
}

const SQL = `
  WITH m AS (
    SELECT
      CASE WHEN m.channel = 'email' THEN lower(m.recipient)
           ELSE right(regexp_replace(m.recipient, '[^0-9]', '', 'g'), 10)
      END AS k,
      m.channel,
      m.sent_at,
      COALESCE(c.name, m.campaign_id) AS campaign
    FROM messages m
    LEFT JOIN campaigns c ON c.id = m.campaign_id
    WHERE m.sent_at >= $1 AND m.sent_at < $2
      AND m.send_status = 'accepted'
  )
  SELECT k,
         count(*)::int AS count,
         max(sent_at) AS last_sent_at,
         (array_agg(campaign ORDER BY sent_at DESC))[1] AS last_campaign,
         array_agg(DISTINCT channel) AS channels
    FROM m
   WHERE k = ANY($3::text[])
   GROUP BY k
`;

/**
 * @param {{phones?:string[], emails?:string[], from:string, to:string}} input
 * @param {(sql:string, params:any[]) => Promise<any[]>} query
 * @returns {Promise<{ok:true, matches:object[]} | {ok:false, status:number, error:string}>}
 *   matches: [{ input, type:"phone"|"email", count, lastSentAt, lastCampaign, channels }]
 *   `input` es el valor tal cual lo mandó el frontend, para que lo pueda
 *   cruzar con sus contactos.
 */
async function findRecentRecipients(input, query) {
  const { phones = [], emails = [], from, to } = input || {};
  if (!Array.isArray(phones) || !Array.isArray(emails)) {
    return { ok: false, status: 400, error: "phones y emails deben ser arrays." };
  }
  if (phones.length + emails.length > MAX_ITEMS) {
    return { ok: false, status: 400, error: `Máximo ${MAX_ITEMS} teléfonos + correos por consulta.` };
  }
  const range = parseRange(from, to);
  if (range.error) return { ok: false, status: 400, error: range.error };

  // clave normalizada -> lista de inputs originales que la producen
  const porClave = new Map();
  const agregar = (clave, original, type) => {
    if (!clave) return;
    if (!porClave.has(clave)) porClave.set(clave, []);
    porClave.get(clave).push({ input: original, type });
  };
  for (const p of phones) agregar(phoneKey(p), String(p), "phone");
  for (const e of emails) for (const k of emailKeys(e)) agregar(k, String(e), "email");

  if (!porClave.size) return { ok: true, matches: [] };

  const rows = await query(SQL, [range.desde, range.hasta, [...porClave.keys()]]);

  // Un mismo input puede coincidir por dos claves (correo original y
  // corregido): se fusiona en una sola entrada.
  const porInput = new Map();
  for (const r of rows || []) {
    for (const { input: original, type } of porClave.get(r.k) || []) {
      const id = `${type}|${original}`;
      const prev = porInput.get(id);
      const last = r.last_sent_at ? new Date(r.last_sent_at) : null;
      if (!prev) {
        porInput.set(id, {
          input: original,
          type,
          count: Number(r.count) || 0,
          lastSentAt: last ? last.toISOString() : null,
          lastCampaign: r.last_campaign || null,
          channels: Array.isArray(r.channels) ? [...r.channels] : [],
        });
      } else {
        prev.count += Number(r.count) || 0;
        if (last && (!prev.lastSentAt || last > new Date(prev.lastSentAt))) {
          prev.lastSentAt = last.toISOString();
          prev.lastCampaign = r.last_campaign || prev.lastCampaign;
        }
        for (const ch of r.channels || []) if (!prev.channels.includes(ch)) prev.channels.push(ch);
      }
    }
  }
  return { ok: true, matches: [...porInput.values()] };
}

module.exports = { findRecentRecipients, parseRange, phoneKey, emailKeys, SQL };
