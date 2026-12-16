import { afterAll, describe, expect, it, vi } from "vitest";
import { GET } from "../../src/app/api/health/route";
import { db } from "../../src/lib/db";

afterAll(async () => void (await db.$disconnect()));

describe("/api/health (BT-20)", () => {
  it("200, коли база відповідає", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });

  it("503 без тексту помилки, коли запит до бази падає", async () => {
    const query = vi.spyOn(db, "$queryRaw").mockRejectedValueOnce(new Error("connect ECONNREFUSED db:5432"));
    const response = await GET();
    expect(query).toHaveBeenCalled();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: "unavailable" });
    query.mockRestore();
  });
});
