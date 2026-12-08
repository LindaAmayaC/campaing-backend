jest.mock("axios");
jest.mock("../src/lib/db", () => ({
  isEnabled: () => true,
  updateDeliveryByProviderId: jest.fn(),
}));
jest.mock("../src/lib/logger", () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

let axios, db, logger;

const delivered = (messageId) => ({
  messageId,
  status: { groupName: "DELIVERED" },
});

describe("smsPoller: reportes sin fila", () => {
  let pollOnce;
  beforeEach(() => {
    process.env.ONMALL_AUTH = "x";
    // Módulos frescos: la cola de pendientes es estado de módulo.
    jest.isolateModules(() => {
      axios = require("axios");
      db = require("../src/lib/db");
      logger = require("../src/lib/logger");
      ({ pollOnce } = require("../src/lib/smsPoller"));
    });
  });

  test("un reporte que llega antes que la fila se aplica en la pasada siguiente", async () => {
    axios.get
      .mockResolvedValueOnce({ data: { results: [delivered("m1")] } })
      .mockResolvedValueOnce({ data: { results: [] } });
    db.updateDeliveryByProviderId.mockResolvedValueOnce(0).mockResolvedValueOnce(1);

    expect(await pollOnce()).toBe(0);
    expect(await pollOnce()).toBe(1);
    expect(db.updateDeliveryByProviderId).toHaveBeenCalledTimes(2);
    expect(db.updateDeliveryByProviderId.mock.calls[1][1]).toBe("m1");
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test("se descarta y se avisa tras 3 pasadas sin encontrar la fila", async () => {
    axios.get
      .mockResolvedValueOnce({ data: { results: [delivered("m2")] } })
      .mockResolvedValue({ data: { results: [] } });
    db.updateDeliveryByProviderId.mockResolvedValue(0);

    await pollOnce();
    await pollOnce();
    await pollOnce();
    await pollOnce();
    expect(db.updateDeliveryByProviderId).toHaveBeenCalledTimes(3);
    expect(logger.warn).toHaveBeenCalledWith("smsPoller.message_not_found", { dropped: 1 });
  });
});
