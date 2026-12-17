/**
 * Validación y limpieza de correos antes de enviar una campaña.
 *
 * classifyEmail(raw) devuelve uno de tres estados:
 *   - VALIDO:    sintaxis correcta y nada sospechoso. Se devuelve en minúsculas.
 *   - CORREGIR:  error de dedo evidente (gmial.com, .con, espacios…). Se
 *                devuelve ya arreglado. Solo se usa para el envío: en Bitrix
 *                el contacto queda igual.
 *   - DESCARTAR: ficticio, roto o temporal. No se envía.
 *
 * Regla de oro: ante la duda, VALIDO. Solo se descarta lo evidentemente
 * falso o roto, y solo se corrige lo que es 100% deducible.
 */

const dns = require("dns").promises;

const VALIDO = "VALIDO";
const CORREGIR = "CORREGIR";
const DESCARTAR = "DESCARTAR";

// Proveedores grandes contra los que se comparan los errores de dedo.
// `soloCom`: el proveedor solo existe como .com (gmail.co / gmail.es → gmail.com).
const PROVEEDORES = {
  gmail: { soloCom: true },
  hotmail: { soloCom: false }, // hotmail.es, hotmail.co.uk… son reales
  outlook: { soloCom: false },
  yahoo: { soloCom: false },
};

// Dominios reales que se parecen a un proveedor y NO deben "corregirse".
const PARECIDOS_REALES = new Set([
  "mail", "email", "ymail", "gmx", "live", "msn", "aol", "icloud", "me",
  "outlook", "hotmail", "gmail", "yahoo", "rocketmail",
]);

// Extensiones mal escritas → .com
const TLD_TYPOS = new Set([
  "con", "comm", "cpm", "cim", "vom", "xom", "cmo", "ocm", "comn", "coom", "cm",
]);

// Dominios desechables / temporales.
const DOMINIOS_TEMPORALES = new Set([
  "yopmail.com", "yopmail.net", "yopmail.fr", "mailinator.com",
  "guerrillamail.com", "guerrillamail.net", "guerrillamail.org",
  "guerrillamailblock.com", "sharklasers.com", "grr.la",
  "temp-mail.org", "tempmail.com", "tempmail.net", "tempmailo.com",
  "10minutemail.com", "10minutemail.net", "trashmail.com", "getnada.com",
  "maildrop.cc", "dispostable.com", "throwawaymail.com", "fakeinbox.com",
  "mintemail.com", "emailondeck.com", "mohmal.com", "mailnesia.com",
]);

// Dominios de relleno.
const DOMINIOS_FICTICIOS = new Set([
  "notiene.com", "sincorreo.com", "noaplica.com", "ninguno.com",
  "correo.com", "ejemplo.com", "example.com", "example.org", "test.com",
  "prueba.com", "fake.com", "na.com", "nn.com", "no.com", "xxx.com",
  "asdf.com", "dominio.com", "empresa.com",
]);

// Dominios reales que ya no prestan servicio de correo: el DNS todavía
// anuncia un servidor, pero no responde (rebotes confirmados en SES).
const DOMINIOS_CERRADOS = new Map([
  ["une.net.co", "UNE ya no presta servicio de correo"],
]);

// Usuario (lo de antes del @) de relleno. Se compara contra el usuario
// COMPLETO sin números ni separadores: "no.tiene123" → "notiene".
// Así "natalia@" o "clientes.ventas@" NO se descartan.
const USUARIOS_FICTICIOS = new Set([
  "notiene", "notengo", "notienecorreo", "notieneemail", "notienemail",
  "sincorreo", "sinemail", "sinmail", "noaplica", "na", "nn", "no", "ninguno",
  "ninguna", "nada", "none", "null", "nulo", "usuario", "user", "cliente",
  "client", "prueba", "pruebas", "test", "testing", "tests", "ejemplo",
  "example", "fake", "falso", "asdf", "asdfg", "asdfgh", "qwerty", "qwer",
  "zxcv", "abc", "abcd", "abcde", "noreply", "norespond", "noresponder",
  "donotreply",
]);

function resultado(original, status, email, reason) {
  return { original, status, email: status === DESCARTAR ? "" : email, reason: reason || "" };
}

/** Distancia de edición con transposición (gmial → gmail = 1). */
function distancia(a, b) {
  const d = [];
  for (let i = 0; i <= a.length; i++) d.push([i]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const costo = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + costo);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

function esUsuarioFicticio(local) {
  const limpio = local.replace(/[._\-+\d]/g, "");
  if (USUARIOS_FICTICIOS.has(limpio)) return true;
  // Solo números secuenciales: 123@, 12345@, 1234567@
  if (/^\d+$/.test(local) && "1234567890".startsWith(local) && local.length >= 3) return true;
  // Un solo carácter repetido: aaaa@, xxxx@, 1111@
  if (/^(.)\1{2,}$/.test(local.replace(/[._\-]/g, ""))) return true;
  return false;
}

/**
 * Corrige errores de dedo del dominio. Devuelve { dominio, motivo } o null
 * si no hay nada que corregir.
 */
function corregirDominio(dominio) {
  const partes = dominio.split(".");
  let motivo = "";

  // 1) Extensión: .con / .comm → .com
  const ultima = partes[partes.length - 1];
  if (TLD_TYPOS.has(ultima)) {
    partes[partes.length - 1] = "com";
    motivo = "Typo en extensión";
  }
  // 1b) Lo mismo antes de una extensión de país: neiway.con.co → neiway.com.co
  const penultima = partes[partes.length - 2];
  if (
    partes.length >= 3 &&
    /^[a-z]{2}$/.test(ultima) &&
    penultima !== "cm" &&
    TLD_TYPOS.has(penultima)
  ) {
    partes[partes.length - 2] = "com";
    motivo = "Typo en extensión";
  }

  // 2) Proveedor: solo dominios "base.tld" o "base.com.cc" (no subdominios
  //    corporativos tipo mail.empresa.com).
  const base = partes[0];
  const forma = partes.length === 2 || (partes.length === 3 && partes[1] === "com");
  if (forma && !PARECIDOS_REALES.has(base)) {
    const candidatos = Object.keys(PROVEEDORES)
      .map((p) => ({ p, d: distancia(base, p) }))
      .sort((x, y) => x.d - y.d);
    const mejor = candidatos[0];
    const empate = candidatos[1] && candidatos[1].d === mejor.d;
    // Solo 1 letra de diferencia, sin empate y con la misma primera letra
    // (así wahoo.com no se vuelve yahoo.com). Los más lejanos (hxtmial.com)
    // NO se adivinan: los descarta la consulta DNS si el dominio no existe,
    // y así no se pierden dominios reales parecidos como hotmart.com.
    if (mejor.d === 1 && !empate && base[0] === mejor.p[0]) {
      partes[0] = mejor.p;
      motivo = "Typo en dominio";
    }
  }

  // 3) Proveedor con extensión que no existe: gmail.co, gmail.com.co, hotmail.co
  const prov = PROVEEDORES[partes[0]];
  if (prov && forma) {
    const ext = partes.slice(1).join(".");
    if ((prov.soloCom && ext !== "com") || ext === "co") {
      partes.splice(1, partes.length - 1, "com");
      motivo = motivo || "Typo en extensión";
    }
  }

  const nuevo = partes.join(".");
  return nuevo === dominio ? null : { dominio: nuevo, motivo };
}

/**
 * Clasifica un correo. Siempre devuelve
 * { original, status: VALIDO|CORREGIR|DESCARTAR, email, reason }.
 */
function classifyEmail(raw) {
  const original = raw == null ? "" : String(raw);
  const recortado = original.trim();
  if (!recortado) return resultado(original, DESCARTAR, "", "Vacío");

  let email = recortado.toLowerCase();
  const motivos = [];
  if (recortado !== original) motivos.push("Espacios al inicio/final");

  // Punto sobrante al final: juan@gmail.com.
  if (/\.$/.test(email) && email.includes("@")) {
    email = email.replace(/\.+$/, "");
    motivos.push("Punto sobrante al final");
  }

  // Tildes, diéresis y ñ: los proveedores (Gmail, Hotmail, Outlook, Yahoo)
  // no las permiten, así que josé@gmail.com no existe; casi seguro es
  // jose@gmail.com escrito con tilde por costumbre. NFD separa la letra de
  // su marca (é → e + ´) y se quita la marca.
  const sinTildes = email.normalize("NFD").replace(/[̀-ͯ]/g, "");
  if (sinTildes !== email) {
    email = sinTildes;
    motivos.push("Tenía tildes o ñ");
  }

  if (/\s/.test(email)) return resultado(original, DESCARTAR, "", "Sintaxis inválida: espacios internos");
  const arrobas = (email.match(/@/g) || []).length;
  if (arrobas === 0) return resultado(original, DESCARTAR, "", "Sintaxis inválida: falta @");
  if (arrobas > 1) return resultado(original, DESCARTAR, "", "Sintaxis inválida: más de un @");

  let [local, dominio] = email.split("@");
  if (!local || !dominio) return resultado(original, DESCARTAR, "", "Sintaxis inválida");

  // Caracteres: tildes, ñ, comas, etc.
  if (!/^[a-z0-9._%+'\-]+$/.test(local)) return resultado(original, DESCARTAR, "", "Caracteres inválidos");
  if (!/^[a-z0-9.\-]+$/.test(dominio)) return resultado(original, DESCARTAR, "", "Caracteres inválidos");
  if (/^\.|\.$|\.\./.test(local)) return resultado(original, DESCARTAR, "", "Sintaxis inválida");

  const etiquetas = dominio.split(".");
  if (etiquetas.length < 2) return resultado(original, DESCARTAR, "", "Sin extensión de dominio");
  if (etiquetas.some((e) => !e || /^-|-$/.test(e))) return resultado(original, DESCARTAR, "", "Sintaxis inválida");

  const fix = corregirDominio(dominio);
  if (fix) {
    dominio = fix.dominio;
    motivos.push(fix.motivo);
  }

  if (!/^[a-z]{2,}$/.test(dominio.split(".").pop())) {
    return resultado(original, DESCARTAR, "", "Extensión inválida");
  }
  if (DOMINIOS_TEMPORALES.has(dominio) || dominio.startsWith("guerrillamail.")) {
    return resultado(original, DESCARTAR, "", "Dominio temporal");
  }
  if (DOMINIOS_FICTICIOS.has(dominio)) return resultado(original, DESCARTAR, "", "Correo ficticio");
  if (DOMINIOS_CERRADOS.has(dominio)) return resultado(original, DESCARTAR, "", DOMINIOS_CERRADOS.get(dominio));
  if (esUsuarioFicticio(local)) return resultado(original, DESCARTAR, "", "Correo ficticio");

  const final = `${local}@${dominio}`;
  if (motivos.length) return resultado(original, CORREGIR, final, motivos.join(" + "));
  return resultado(original, VALIDO, final, "");
}

/**
 * Verificador de DNS: ¿el dominio puede recibir correo?
 * Devuelve:
 *   - true: tiene servidor de correo (registro MX).
 *   - { reason }: no puede recibir correo (motivo para mostrar):
 *       · el dominio no existe;
 *       · existe pero no tiene MX (solo página web, p. ej.). La norma
 *         antigua permite entregar al registro A, pero en la práctica esos
 *         servidores no reciben correo y rebotan (confirmado en SES);
 *       · "MX nulo" (RFC 7505): el dominio declara que no recibe correo.
 *   - null: no se pudo saber (timeout, DNS caído…). Ante null NO se
 *     descarta (regla de oro).
 * Cachea por dominio durante la vida del proceso.
 */
function createMxChecker({
  resolveMx = (d) => dns.resolveMx(d),
  timeoutMs = 3000,
} = {}) {
  const cache = new Map();

  const conTimeout = (p) => {
    let timer;
    const limite = new Promise((_, rej) => {
      timer = setTimeout(() => rej(Object.assign(new Error("timeout"), { code: "ETIMEOUT" })), timeoutMs);
    });
    return Promise.race([p, limite]).finally(() => clearTimeout(timer));
  };

  async function consultar(dominio) {
    let mx;
    try {
      mx = await conTimeout(resolveMx(dominio));
    } catch (e) {
      if (e.code === "ENOTFOUND") return { reason: "El dominio no existe" };
      if (e.code === "ENODATA") return { reason: "El dominio no tiene correo" };
      return null;
    }
    if (!Array.isArray(mx) || mx.length === 0) return { reason: "El dominio no tiene correo" };
    const reales = mx.filter((r) => {
      const host = String(r?.exchange || "").trim();
      return host && host !== ".";
    });
    if (!reales.length) return { reason: "El dominio no recibe correo" };
    return true;
  }

  return function checkDomain(dominio) {
    if (!cache.has(dominio)) cache.set(dominio, consultar(dominio));
    return cache.get(dominio);
  };
}

/**
 * Clasifica una lista de destinatarios {email, name}.
 * Devuelve { keep, corrected, discarded, summary }:
 *   - keep: destinatarios a enviar, con el email ya limpio.
 *   - corrected / discarded: detalle para mostrar o descargar.
 * Si se pasa checkDomain, los dominios que no reciben correo se descartan.
 */
async function filterRecipients(recipients, { checkDomain, checkBounced } = {}) {
  const clasificados = recipients.map((r) => ({ r, c: classifyEmail(r.email) }));

  if (checkDomain) {
    const dominios = [...new Set(
      clasificados.filter(({ c }) => c.status !== DESCARTAR).map(({ c }) => c.email.split("@")[1]),
    )];
    const existe = new Map(
      await Promise.all(dominios.map(async (d) => [d, await checkDomain(d)])),
    );
    for (const item of clasificados) {
      if (item.c.status === DESCARTAR) continue;
      const r = existe.get(item.c.email.split("@")[1]);
      // false se mantiene por compatibilidad; { reason } trae el motivo.
      if (r === false || (r && typeof r === "object")) {
        const motivo = (r && r.reason) || "Dominio no recibe correo";
        item.c = resultado(item.c.original, DESCARTAR, "", motivo);
      }
    }
  }

  // Correos que ya rebotaron o se quejaron en envíos anteriores. Se mira el
  // correo final (corregido) y el original, por si rebotó con cualquiera.
  if (checkBounced) {
    const vivos = clasificados.filter(({ c }) => c.status !== DESCARTAR);
    const consulta = new Set();
    for (const { c } of vivos) {
      consulta.add(c.email);
      consulta.add(String(c.original || "").trim().toLowerCase());
    }
    let rebotados = new Map();
    try {
      rebotados = (await checkBounced([...consulta])) || new Map();
    } catch (_) {
      rebotados = new Map(); // nunca bloquear el envío por esto
    }
    for (const item of vivos) {
      const motivo =
        rebotados.get(item.c.email) ||
        rebotados.get(String(item.c.original || "").trim().toLowerCase());
      if (motivo) item.c = resultado(item.c.original, DESCARTAR, "", motivo);
    }
  }

  const keep = [];
  const corrected = [];
  const discarded = [];
  for (const { r, c } of clasificados) {
    if (c.status === DESCARTAR) {
      discarded.push({ original: c.original, name: r.name || "", reason: c.reason });
      continue;
    }
    if (c.status === CORREGIR) {
      corrected.push({ original: c.original, email: c.email, name: r.name || "", reason: c.reason });
    }
    keep.push({ ...r, email: c.email });
  }

  return {
    keep,
    corrected,
    discarded,
    summary: {
      total: recipients.length,
      valid: keep.length - corrected.length,
      corrected: corrected.length,
      discarded: discarded.length,
    },
  };
}

module.exports = {
  VALIDO,
  CORREGIR,
  DESCARTAR,
  classifyEmail,
  createMxChecker,
  filterRecipients,
};
