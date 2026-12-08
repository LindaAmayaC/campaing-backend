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

  test("false si el dominio no existe", async () => {
    const check = createMxChecker({ resolveMx: async () => { throw err("ENOTFOUND"); } });
    expect(await check("hxtmial.com")).toBe(false);
  });

  test("sin MX pero con registro A → true", async () => {
    const check = createMxChecker({
      resolveMx: async () => { throw err("ENODATA"); },
      resolve4: async () => ["1.2.3.4"],
    });
    expect(await check("empresa.co")).toBe(true);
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

  test("si el DNS no responde (null) no descarta", async () => {
    const r = await filterRecipients(lista, { checkDomain: async () => null });
    expect(r.summary.discarded).toBe(1);
  });
});
