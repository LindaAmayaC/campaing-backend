// Reintento de actualizaciones de estado que llegan por webhook.
//
// Un aviso de entrega (SES Delivery/Bounce, etc.) puede llegar en el instante
// entre que el proveedor aceptó el mensaje y que guardamos la fila en la DB.
// En ese caso el UPDATE afecta 0 filas: en vez de perder el aviso, esperamos
// un poco y lo volvemos a intentar.

const DEFAULT_DELAYS_MS = [2000, 5000, 15000];

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {() => Promise<number>} update  ejecuta el UPDATE y devuelve rowCount
 * @param {object} [opts]
 * @param {number[]} [opts.delaysMs]  espera antes de cada reintento
 * @param {(ms:number)=>Promise<void>} [opts.sleep]  inyectable para tests
 * @returns {Promise<{updated:number, attempts:number}>}
 */
async function updateWithRetry(update, opts = {}) {
  const delays = opts.delaysMs || DEFAULT_DELAYS_MS;
  const sleep = opts.sleep || defaultSleep;

  let attempts = 1;
  let updated = await update();
  for (const ms of delays) {
    if (updated > 0) break;
    await sleep(ms);
    attempts += 1;
    updated = await update();
  }
  return { updated, attempts };
}

module.exports = { updateWithRetry, DEFAULT_DELAYS_MS };
