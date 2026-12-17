const {
  classifyEmail,
  createMxChecker,
  filterRecipients,
} = require("../src/lib/email");

const estado = (e) => classifyEmail(e).status;
const limpio = (e) => classifyEmail(e).email;

describe("classifyEmail — VALIDO", () => {
  test.each([
    "maria.perez@gmail.com",
    "juan_23@hotmail.com",
    "ventas@agencia.co", // .co de Colombia NO se toca
    "info@viajesyviajes.com.co",
    "ana+promo@outlook.es",
    "pedro@yahoo.com.mx",
    "natalia@gmail.com", // contiene "na" pero no es ficticio
    "annie@hotmail.com", // contiene "nn"
    "clientes.ventas@empresa.co", // contiene "cliente"
    "contacto@hotmart.com", // parecido a hotmail pero real
    "laura@wahoo.com", // parecido a yahoo pero otra primera letra
    "carlos@mail.com",
    "sofia@ymail.com",
  ])("%s", (e) => {
    expect(estado(e)).toBe("VALIDO");
  });

  test("devuelve en minúsculas", () => {
    expect(classifyEmail("Pedro.Gomez@Gmail.COM")).toMatchObject({
      status: "VALIDO",
      email: "pedro.gomez@gmail.com",
      reason: "",
    });
  });
});

describe("classifyEmail — CORREGIR", () => {
  test.each([
    ["maria@gmial.com", "maria@gmail.com"],
    ["maria@gmil.com", "maria@gmail.com"],
    ["juan@hoitmail.com", "juan@hotmail.com"],
    ["juan@hotmal.com", "juan@hotmail.com"],
    ["ana@outlok.com", "ana@outlook.com"],
    ["ana@outlook.con", "ana@outlook.com"],
    ["luis@gmail.comm", "luis@gmail.com"],
    ["luis@gmial.con", "luis@gmail.com"],
    ["luis@gmail.co", "luis@gmail.com"],
    ["luis@gmail.com.co", "luis@gmail.com"],
    ["luis@hotmail.co", "luis@hotmail.com"],
    ["luis@gmail.c0m", "luis@gmail.com"],
    ["rosa@yaho.com", "rosa@yahoo.com"],
    ["  Pedro@Gmail.com ", "pedro@gmail.com"],
    ["juan@gmail.com.", "juan@gmail.com"],
    ["ventas@agencia.con", "ventas@agencia.com"],
    ["gerencia@neiway.con.co", "gerencia@neiway.com.co"],
    ["ventas@empresa.comm.mx", "ventas@empresa.com.mx"],
    ["josé@gmail.com", "jose@gmail.com"],
    ["María.Peña@hotmail.com", "maria.pena@hotmail.com"],
    ["agüero@gmail.com", "aguero@gmail.com"],
    ["juan@gmáil.com", "juan@gmail.com"],
    ["juan@españa.com", "juan@espana.com"],
    ["andrés@gmial.com", "andres@gmail.com"],
  ])("%s → %s", (entrada, salida) => {
    const r = classifyEmail(entrada);
    expect(r.status).toBe("CORREGIR");
    expect(r.email).toBe(salida);
    expect(r.reason).not.toBe("");
  });

  test("el motivo de las tildes es claro", () => {
    expect(classifyEmail("josé@gmail.com").reason).toBe("Tenía tildes o ñ");
  });

  test("no cambia extensiones reales de país de hotmail/yahoo", () => {
    expect(limpio("a.b@hotmail.es")).toBe("a.b@hotmail.es");
    expect(estado("a.b@hotmail.com.ar")).toBe("VALIDO");
  });
});

describe("classifyEmail — DESCARTAR", () => {
  test.each([
    ["", "Vacío"],
    [null, "Vacío"],
    ["notiene@gmail.com", "Correo ficticio"],
    ["no.tiene123@hotmail.com", "Correo ficticio"],
    ["sincorreo@gmail.com", "Correo ficticio"],
    ["NA@gmail.com", "Correo ficticio"],
    ["nn@hotmail.com", "Correo ficticio"],
    ["cliente@gmail.com", "Correo ficticio"],
    ["prueba1@gmail.com", "Correo ficticio"],
    ["test@test.com", "Correo ficticio"],
    ["asdf@gmail.com", "Correo ficticio"],
    ["12345@gmail.com", "Correo ficticio"],
    ["aaaa@gmail.com", "Correo ficticio"],
    ["xxxx@hotmail.com", "Correo ficticio"],
    ["juan@notiene.com", "Correo ficticio"],
    ["juan@yopmail.com", "Dominio temporal"],
    ["pedro@une.net.co", "UNE ya no presta servicio de correo"],
    ["juan@guerrillamail.info", "Dominio temporal"],
    ["juangmail.com", "Sintaxis inválida: falta @"],
    ["juan@@gmail.com", "Sintaxis inválida: más de un @"],
    ["juan perez@gmail.com", "Sintaxis inválida: espacios internos"],
    ["juan@gmail", "Sin extensión de dominio"],
    ["juan¿@gmail.com", "Caracteres inválidos"],
    ["juan#perez@gmail.com", "Caracteres inválidos"],
    ["juan@gmail,com", "Caracteres inválidos"],
    ["juan..perez@gmail.com", "Sintaxis inválida"],
    ["juan@agencia.c0m", "Extensión inválida"],
  ])("%s → %s", (entrada, motivo) => {
    const r = classifyEmail(entrada);
    expect(r.status).toBe("DESCARTAR");
    expect(r.email).toBe("");
    expect(r.reason).toBe(motivo);
  });
});

describe("createMxChecker", () => {
  const err = (code) => Object.assign(new Error(code), { code });

  test("true si tiene MX", async () => {
    const check = createMxChecker({ resolveMx: async () => [{ exchange: "mx" }] });
    expect(await check("gmail.com")).toBe(true);
  });

  test("dominio que no existe → motivo", async () => {
    const check = createMxChecker({ resolveMx: async () => { throw err("ENOTFOUND"); } });
    expect(await check("hxtmial.com")).toEqual({ reason: "El dominio no existe" });
  });

  test("sin MX (solo página web) → no tiene correo", async () => {
    const sinMx = createMxChecker({ resolveMx: async () => { throw err("ENODATA"); } });
    expect(await sinMx("vacacionate.com")).toEqual({ reason: "El dominio no tiene correo" });
    const vacio = createMxChecker({ resolveMx: async () => [] });
    expect(await vacio("x.com")).toEqual({ reason: "El dominio no tiene correo" });
  });

  test("MX nulo (RFC 7505) → no recibe correo", async () => {
    const nulo = createMxChecker({ resolveMx: async () => [{ exchange: "", priority: 0 }] });
    expect(await nulo("comertex.com")).toEqual({ reason: "El dominio no recibe correo" });
    const punto = createMxChecker({ resolveMx: async () => [{ exchange: ".", priority: 0 }] });
    expect(await punto("y.com")).toEqual({ reason: "El dominio no recibe correo" });
  });

  test("null (no descarta) si el DNS falla o tarda", async () => {
    const caido = createMxChecker({ resolveMx: async () => { throw err("ESERVFAIL"); } });
    expect(await caido("x.com")).toBe(null);
    const lento = createMxChecker({ resolveMx: () => new Promise(() => {}), timeoutMs: 20 });
    expect(await lento("y.com")).toBe(null);
  });

  test("consulta cada dominio una sola vez", async () => {
    const resolveMx = jest.fn(async () => [{ exchange: "mx" }]);
    const check = createMxChecker({ resolveMx });
    await Promise.all([check("a.com"), check("a.com"), check("a.com")]);
    expect(resolveMx).toHaveBeenCalledTimes(1);
  });
});

describe("filterRecipients", () => {
  const lista = [
    { email: "maria@gmail.com", name: "María" },
    { email: "juan@gmial.com", name: "Juan" },
    { email: "notiene@gmail.com", name: "Pedro" },
    { email: "ana@hxtmial.com", name: "Ana" },
  ];

  test("sin DNS: separa válidos, corregidos y descartados", async () => {
    const r = await filterRecipients(lista);
    expect(r.summary).toEqual({ total: 4, valid: 2, corrected: 1, discarded: 1 });
    expect(r.keep.map((x) => x.email)).toEqual([
      "maria@gmail.com",
      "juan@gmail.com",
      "ana@hxtmial.com",
    ]);
    expect(r.keep[1].name).toBe("Juan");
    expect(r.corrected[0]).toMatchObject({ original: "juan@gmial.com", email: "juan@gmail.com" });
  });

  test("con DNS: descarta dominios que no reciben correo", async () => {
    const checkDomain = async (d) => (d === "hxtmial.com" ? false : true);
    const r = await filterRecipients(lista, { checkDomain });
    expect(r.summary).toEqual({ total: 4, valid: 1, corrected: 1, discarded: 2 });
    expect(r.discarded.find((x) => x.original === "ana@hxtmial.com").reason).toBe(
      "Dominio no recibe correo",
    );
  });

  test("con DNS: usa el motivo que da el verificador", async () => {
    const checkDomain = async (d) =>
      d === "hxtmial.com" ? { reason: "El dominio no tiene correo" } : true;
    const r = await filterRecipients(lista, { checkDomain });
    expect(r.discarded.find((x) => x.original === "ana@hxtmial.com").reason).toBe(
      "El dominio no tiene correo",
    );
  });

  test("si el DNS no responde (null) no descarta", async () => {
    const r = await filterRecipients(lista, { checkDomain: async () => null });
    expect(r.summary.discarded).toBe(1);
  });
});

describe("classifyEmail — no toca extensiones de país reales", () => {
  test.each(["ana@empresa.com.co", "ana@universidad.edu.co", "ana@alcaldia.gov.co", "ana@sitio.co.uk"])(
    "%s queda igual",
    (e) => {
      const r = classifyEmail(e);
      expect(r.status).toBe("VALIDO");
      expect(r.email).toBe(e);
    },
  );
});
