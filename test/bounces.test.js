jest.mock("../src/lib/logger", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const { createBounceChecker, motivoCorto, esPermanente } = require("../src/lib/bounces");
const { filterRecipients } = require("../src/lib/email");

const NO_EXISTE = "smtp; 550-5.1.1 The email account that you tried to reach does not exist.";
const LLENO = "smtp; 554 4.4.7 Message expired: unable to deliver in 840 minutes.<452-4.2.2 The recipient's inbox is out of storage space.";
const ACCESO = "smtp; 550 5.4.1 Recipient address rejected: Access denied.";
const SIN_DNS = "smtp; 550 4.4.7 Message expired: unable to deliver in 840 minutes.<421 4.4.0 Unable to lookup DNS for ebd.com.co>";
const SUPRESION = "Amazon SES did not send the message to this address because it is on the suppression list for your account.";

describe("motivoCorto / esPermanente", () => {
  test.each([
    [NO_EXISTE, "La cuenta no existe", true],
    [LLENO, "Buzón lleno", false],
    [ACCESO, "La empresa no recibe nuestros correos", true],
    [SIN_DNS, "El dominio no recibe correo", true],
    [SUPRESION, "Amazon lo bloqueó por rebotes anteriores", true],
    ["Transient/General", "Rebotó", false],
  ])("%s", (reason, corto, perm) => {
    expect(motivoCorto(reason)).toBe(corto);
    expect(esPermanente({ reason })).toBe(perm);
  });

  test("el tipo de SES manda: Permanent siempre es permanente", () => {
    expect(esPermanente({ bounceType: "Permanent", reason: LLENO })).toBe(true);
  });
});

describe("createBounceChecker", () => {
  const filas = [
    { email: "noexiste@gmail.com", status: "bounced", reason: NO_EXISTE, bounce_type: null },
    { email: "lleno1@gmail.com", status: "bounced", reason: LLENO, bounce_type: null },
    { email: "lleno2@gmail.com", status: "bounced", reason: LLENO, bounce_type: "Transient" },
    { email: "lleno2@gmail.com", status: "bounced", reason: LLENO, bounce_type: "Transient" },
    { email: "spam@gmail.com", status: "complaint", reason: "abuse", bounce_type: null },
  ];
  const query = jest.fn(async (_sql, [emails]) => filas.filter((f) => emails.includes(f.email)));

  test("aplica las reglas y normaliza mayúsculas", async () => {
    const check = createBounceChecker({ query });
    const r = await check(["NoExiste@gmail.com", "lleno1@gmail.com", "lleno2@gmail.com", "spam@gmail.com", "ok@gmail.com"]);
    expect(Object.fromEntries(r)).toEqual({
      "noexiste@gmail.com": "Rebotó antes: la cuenta no existe",
      "lleno2@gmail.com": "Rebotó 2 veces: buzón lleno",
      "spam@gmail.com": "Marcó un correo anterior como spam",
    });
  });

  test("suma la lista de supresión de SES y la cachea", async () => {
    const listSuppressed = jest.fn(async () => [
      { email: "Viejo@Hotmail.com", reason: "BOUNCE" },
      { email: "queja@gmail.com", reason: "COMPLAINT" },
    ]);
    let t = 0;
    const check = createBounceChecker({ query: async () => [], listSuppressed, now: () => t });
    const r = await check(["viejo@hotmail.com", "queja@gmail.com", "ok@gmail.com"]);
    expect(Object.fromEntries(r)).toEqual({
      "viejo@hotmail.com": "Amazon lo bloqueó por rebotes anteriores",
      "queja@gmail.com": "Marcó un correo anterior como spam",
    });
    t = 30 * 60 * 1000; // 30 min después: usa caché
    await check(["x@gmail.com"]);
    expect(listSuppressed).toHaveBeenCalledTimes(1);
    t = 61 * 60 * 1000; // pasó 1 h: refresca
    await check(["x@gmail.com"]);
    expect(listSuppressed).toHaveBeenCalledTimes(2);
  });

  test("si SES no da permiso, sigue con la DB", async () => {
    const listSuppressed = jest.fn(async () => {
      throw Object.assign(new Error("denied"), { name: "AccessDeniedException" });
    });
    const check = createBounceChecker({ query, listSuppressed });
    const r = await check(["noexiste@gmail.com"]);
    expect(r.get("noexiste@gmail.com")).toBe("Rebotó antes: la cuenta no existe");
  });

  test("si la DB falla, no lanza", async () => {
    const check = createBounceChecker({ query: async () => { throw new Error("db caída"); } });
    expect((await check(["a@gmail.com"])).size).toBe(0);
  });
});

describe("filterRecipients con checkBounced", () => {
  test("descarta los rebotados por correo original o corregido", async () => {
    const checkBounced = async (emails) => {
      const m = new Map();
      if (emails.includes("juan@gmail.com")) m.set("juan@gmail.com", "Rebotó antes: la cuenta no existe");
      if (emails.includes("ana@hotmail.com")) m.set("ana@hotmail.com", "Marcó un correo anterior como spam");
      return m;
    };
    const r = await filterRecipients(
      [
        { email: "juan@gmial.com", name: "Juan" }, // se corrige a juan@gmail.com, que rebotó
        { email: "ANA@hotmail.com", name: "Ana" },
        { email: "luis@gmail.com", name: "Luis" },
      ],
      { checkBounced },
    );
    expect(r.keep.map((x) => x.email)).toEqual(["luis@gmail.com"]);
    expect(r.discarded.map((x) => x.reason)).toEqual([
      "Rebotó antes: la cuenta no existe",
      "Marcó un correo anterior como spam",
    ]);
    expect(r.summary).toEqual({ total: 3, valid: 1, corrected: 0, discarded: 2 });
  });

  test("si checkBounced falla, no descarta nada", async () => {
    const r = await filterRecipients([{ email: "luis@gmail.com" }], {
      checkBounced: async () => { throw new Error("x"); },
    });
    expect(r.keep).toHaveLength(1);
  });
});
