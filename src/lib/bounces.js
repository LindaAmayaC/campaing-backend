// ¿Este correo ya rebotó (o se quejó) en un envío anterior?
//
// Reenviar a correos que ya rebotaron sube la tasa de rebote de la cuenta
// SES (Amazon revisa la cuenta desde el 5%). Este módulo junta dos fuentes:
//
//   1. Nuestra tabla `messages`: cada rebote con el motivo que dio el
//      servidor del destinatario.
//   2. La lista de supresión de la cuenta SES (si el usuario IAM tiene
//      permiso ses:ListSuppressedDestinations). Incluye rebotes cuyo aviso
//      no quedó guardado en la DB (antes del arreglo del 7-dic) y quejas.
//
// Reglas:
//   - Queja (marcó como spam)                     → se excluye siempre.
//   - Rebote permanente (no existe, dominio sin
//     correo, empresa que rechaza, supresión SES) → se excluye siempre.
//   - Rebote temporal (buzón lleno, no se pudo
//     conectar)                                   → se excluye desde el 2.º.
//
// Si alguna fuente falla, se sigue con la otra (no bloquea envíos).

const logger = require("./logger");

const SOFT_PARA_EXCLUIR = 2;

// Motivo corto para mostrar, a partir del texto del servidor.
function motivoCorto(reason) {
  const w = String(reason || "");
  if (/suppression list/i.test(w)) return "Amazon lo bloqueó por rebotes anteriores";
  if (/out of storage|mailbox full|quota|MailboxFull/i.test(w)) return "Buzón lleno";
  if (/lookup DNS|Unknown mail server|X-Postfix/i.test(w)) return "El dominio no recibe correo";
  if (/Failed to establish|Unable to connect/i.test(w)) return "No se pudo conectar con el servidor";
  if (/authentication level|Block list|Access denied|RestrictedToRecipients|Relay access|requires authentication/i.test(w)) {
    return "La empresa no recibe nuestros correos";
  }
  if (/does not exist|5\.1\.\d|5\.2\.1|RecipientNotFound|no mailbox|not found|mailbox unavailable|inactive/i.test(w)) {
    return "La cuenta no existe";
  }
  return "Rebotó";
}

const minuscula = (t) => t.charAt(0).toLowerCase() + t.slice(1);

const MOTIVOS_TEMPORALES = new Set(["Buzón lleno", "No se pudo conectar con el servidor", "Rebotó"]);

/**
 * ¿Rebote permanente? Usa el tipo que manda SES (guardado en provider_raw
 * desde esta versión) y, para el historial anterior, el texto del motivo.
 */
function esPermanente({ bounceType, reason }) {
  if (bounceType === "Permanent") return true;
  // Sin tipo (historial) o "Transient": decide el motivo. SES marca como
  // "Transient" casos que no se arreglan solos (p. ej. dominio sin DNS).
  return !MOTIVOS_TEMPORALES.has(motivoCorto(reason));
}

const SQL = `
  SELECT lower(recipient)               AS email,
         delivery_status                AS status,
         delivery_reason                AS reason,
         provider_raw->>'bounceType'    AS bounce_type
    FROM messages
   WHERE channel = 'email'
     AND delivery_status IN ('bounced', 'complaint')
     AND lower(recipient) = ANY($1::text[])
`;

/**
 * @param {object} deps
 * @param {(sql:string, params:any[]) => Promise<any[]>} [deps.query]
 *        consulta a la DB que devuelve filas (o null si no hay DB).
 * @param {() => Promise<Array<{email:string, reason:string}>>} [deps.listSuppressed]
 *        lista completa de supresión SES (Reason: BOUNCE | COMPLAINT).
 * @param {number} [deps.ttlMs]  cada cuánto se refresca la lista de supresión.
 * @returns {(emails:string[]) => Promise<Map<string,string>>}
 *          email (minúsculas) → motivo para mostrar. Solo los que se excluyen.
 */
function createBounceChecker({ query, listSuppressed, ttlMs = 60 * 60 * 1000, now = () => Date.now() } = {}) {
  let supresion = null; // { at, map }
  let cargando = null;
  let avisado = false;

  async function mapaSupresion() {
    if (!listSuppressed) return new Map();
    if (supresion && now() - supresion.at < ttlMs) return supresion.map;
    if (!cargando) {
      cargando = (async () => {
        try {
          const lista = await listSuppressed();
          const map = new Map();
          for (const it of lista || []) {
            const e = String(it?.email || "").trim().toLowerCase();
            if (!e) continue;
            map.set(
              e,
              String(it.reason).toUpperCase() === "COMPLAINT"
                ? "Marcó un correo anterior como spam"
                : "Amazon lo bloqueó por rebotes anteriores",
            );
          }
          supresion = { at: now(), map };
          logger.info("bounces.suppression.loaded", { count: map.size });
        } catch (err) {
          if (!avisado) {
            logger.warn("bounces.suppression.unavailable", { error: err?.name || err?.message });
            avisado = true;
          }
          // Reintentar en 10 min en vez de en cada validación.
          supresion = { at: now() - ttlMs + 10 * 60 * 1000, map: supresion?.map || new Map() };
        } finally {
          cargando = null;
        }
        return supresion.map;
      })();
    }
    return cargando;
  }

  async function filasDb(emails) {
    if (!query) return [];
    try {
      return (await query(SQL, [emails])) || [];
    } catch (err) {
      logger.error("bounces.db.failed", { error: err?.message });
      return [];
    }
  }

  return async function checkBounced(emailsIn) {
    const emails = [...new Set((emailsIn || []).map((e) => String(e || "").trim().toLowerCase()).filter(Boolean))];
    const out = new Map();
    if (!emails.length) return out;

    const [filas, sup] = await Promise.all([filasDb(emails), mapaSupresion()]);

    // DB: agrupar por correo
    const porEmail = new Map();
    for (const f of filas) {
      if (!porEmail.has(f.email)) porEmail.set(f.email, []);
      porEmail.get(f.email).push(f);
    }
    for (const [email, lista] of porEmail) {
      const queja = lista.find((f) => f.status === "complaint");
      if (queja) {
        out.set(email, "Marcó un correo anterior como spam");
        continue;
      }
      const duro = lista.find((f) => esPermanente({ bounceType: f.bounce_type, reason: f.reason }));
      if (duro) {
        const m = motivoCorto(duro.reason);
        out.set(email, m.startsWith("Amazon") ? m : `Rebotó antes: ${minuscula(m)}`);
        continue;
      }
      if (lista.length >= SOFT_PARA_EXCLUIR) {
        out.set(email, `Rebotó ${lista.length} veces: ${minuscula(motivoCorto(lista[0].reason))}`);
      }
    }

    // Supresión SES (solo si la DB no dio ya un motivo más concreto)
    for (const email of emails) {
      if (!out.has(email) && sup.has(email)) out.set(email, sup.get(email));
    }
    return out;
  };
}

/**
 * Lee toda la lista de supresión de la cuenta SES (paginada).
 * Requiere permiso IAM ses:ListSuppressedDestinations.
 */
function sesSuppressionLister(getClient) {
  const { ListSuppressedDestinationsCommand } = require("@aws-sdk/client-sesv2");
  return async function listSuppressed() {
    const client = getClient();
    const out = [];
    let NextToken;
    let paginas = 0;
    do {
      const r = await client.send(
        new ListSuppressedDestinationsCommand({ PageSize: 1000, NextToken }),
      );
      for (const s of r.SuppressedDestinationSummaries || []) {
        out.push({ email: s.EmailAddress, reason: s.Reason });
      }
      NextToken = r.NextToken;
      paginas += 1;
    } while (NextToken && paginas < 100);
    return out;
  };
}

module.exports = { createBounceChecker, sesSuppressionLister, motivoCorto, esPermanente };
