const {
  findRecentRecipients,
  parseRange,
  phoneKey,
  emailKeys,
} = require("../src/lib/recentRecipients");

describe("phoneKey", () => {
  test.each([
    ["573001234567", "3001234567"],
    ["+57 300 123 4567", "3001234567"],
    ["3001234567", "3001234567"],
    ["123", ""],
    [null, ""],
  ])("%s → %s", (entrada, salida) => expect(phoneKey(entrada)).toBe(salida));
});

describe("emailKeys", () => {
  test("incluye original en minúsculas y la versión corregida", () => {
    expect(emailKeys(" José@Gmial.com ")).toEqual(["josé@gmial.com", "jose@gmail.com"]);
  });
  test("correo válido da una sola clave", () => {
    expect(emailKeys("ana@gmail.com")).toEqual(["ana@gmail.com"]);
  });
  test("vacío no da claves", () => expect(emailKeys("")).toEqual([]));
});

describe("parseRange", () => {
  test("días de Colombia, ambos incluidos", () => {
    const r = parseRange("2026-12-01", "2026-12-15");
    expect(r.desde.toISOString()).toBe("2026-12-01T05:00:00.000Z");
    expect(r.hasta.toISOString()).toBe("2026-12-16T05:00:00.000Z");
  });
  test.each([
    ["2026-12-15", "2026-12-01"],
    ["15-12-2026", "2026-12-20"],
    ["", "2026-12-01"],
  ])("rechaza %s → %s", (a, b) => expect(parseRange(a, b).error).toBeTruthy());
});

describe("findRecentRecipients", () => {
  const rango = { from: "2026-12-01", to: "2026-12-15" };

  test("cruza teléfonos y correos y devuelve el input original", async () => {
    const query = jest.fn().mockResolvedValue([
      {
        k: "3001234567",
        count: 2,
        last_sent_at: "2026-12-10T15:00:00Z",
        last_campaign: "Cyber Week",
        channels: ["whatsapp", "sms"],
      },
      {
        k: "jose@gmail.com",
        count: 1,
        last_sent_at: "2026-12-03T13:58:07Z",
        last_campaign: "Black Days",
        channels: ["email"],
      },
    ]);
    const r = await findRecentRecipients(
      { ...rango, phones: ["+57 300 123 4567", "3109999999"], emails: ["josé@gmail.com"] },
      query,
    );
    expect(r.ok).toBe(true);
    expect(r.matches).toEqual([
      {
        input: "+57 300 123 4567",
        type: "phone",
        count: 2,
        lastSentAt: "2026-12-10T15:00:00.000Z",
        lastCampaign: "Cyber Week",
        channels: ["whatsapp", "sms"],
      },
      {
        input: "josé@gmail.com",
        type: "email",
        count: 1,
        lastSentAt: "2026-12-03T13:58:07.000Z",
        lastCampaign: "Black Days",
        channels: ["email"],
      },
    ]);
    const [, params] = query.mock.calls[0];
    expect(params[0].toISOString()).toBe("2026-12-01T05:00:00.000Z");
    expect(params[2]).toEqual(
      expect.arrayContaining(["3001234567", "3109999999", "josé@gmail.com", "jose@gmail.com"]),
    );
  });

  test("fusiona un correo que coincide por original y corregido", async () => {
    const query = jest.fn().mockResolvedValue([
      { k: "ana@gmial.com", count: 1, last_sent_at: "2026-12-02T00:00:00Z", last_campaign: "A", channels: ["email"] },
      { k: "ana@gmail.com", count: 2, last_sent_at: "2026-12-05T00:00:00Z", last_campaign: "B", channels: ["email"] },
    ]);
    const r = await findRecentRecipients({ ...rango, emails: ["ana@gmial.com"] }, query);
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0]).toMatchObject({ count: 3, lastCampaign: "B" });
  });

  test("sin teléfonos ni correos no consulta la DB", async () => {
    const query = jest.fn();
    const r = await findRecentRecipients({ ...rango, phones: ["12"], emails: [] }, query);
    expect(r).toEqual({ ok: true, matches: [] });
    expect(query).not.toHaveBeenCalled();
  });

  test("valida el rango", async () => {
    const r = await findRecentRecipients({ from: "x", to: "y", phones: [] }, jest.fn());
    expect(r).toMatchObject({ ok: false, status: 400 });
  });
});
