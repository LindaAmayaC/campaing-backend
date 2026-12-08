const { updateWithRetry } = require("../src/lib/deliveryRetry");

const noSleep = () => Promise.resolve();

describe("updateWithRetry", () => {
  test("actualiza al primer intento sin esperar", async () => {
    const sleep = jest.fn(noSleep);
    const update = jest.fn().mockResolvedValue(1);
    const r = await updateWithRetry(update, { sleep });
    expect(r).toEqual({ updated: 1, attempts: 1 });
    expect(sleep).not.toHaveBeenCalled();
  });

  test("reintenta si la fila aún no existe y la encuentra después", async () => {
    const sleep = jest.fn(noSleep);
    const update = jest
      .fn()
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1);
    const r = await updateWithRetry(update, { sleep, delaysMs: [10, 20, 30] });
    expect(r).toEqual({ updated: 1, attempts: 3 });
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([10, 20]);
  });

  test("se rinde tras agotar los reintentos", async () => {
    const update = jest.fn().mockResolvedValue(0);
    const r = await updateWithRetry(update, { sleep: noSleep, delaysMs: [1, 1, 1] });
    expect(r).toEqual({ updated: 0, attempts: 4 });
    expect(update).toHaveBeenCalledTimes(4);
  });
});
