import { afterEach, describe, expect, it } from "vitest";
import { POST as tickPost } from "../app/api/tick/route";
import { POST as uploadPost } from "../app/api/upload/route";
import { GET as health } from "../app/api/health/route";

const OLD = process.env.TICK_SECRET;
afterEach(() => { process.env.TICK_SECRET = OLD; });
const tickReq = (headers: Record<string, string> = {}) => new Request("http://x/api/tick", { method: "POST", headers });

describe("route protection and error handling", () => {
  it("/api/health is public", async () => {
    expect(health().status).toBe(200);
  });

  it("/api/tick requires the x-tick-secret header", async () => {
    process.env.TICK_SECRET = "s3cret";
    expect((await tickPost(tickReq())).status).toBe(401);
    expect((await tickPost(tickReq({ "x-tick-secret": "wrong" }))).status).toBe(401);
  });

  it("/api/tick refuses everyone when no secret is configured", async () => {
    delete process.env.TICK_SECRET;
    expect((await tickPost(tickReq({ "x-tick-secret": "" }))).status).toBe(401);
  });

  it("/api/tick with the right secret fails as JSON (no DATABASE_URL here), never an unhandled 500", async () => {
    process.env.TICK_SECRET = "s3cret";
    const res = await tickPost(tickReq({ "x-tick-secret": "s3cret" }));
    expect(res.headers.get("content-type")).toMatch(/json/);
    expect((await res.json()).ok).toBe(false);
  });

  it("/api/upload rejects a non-multipart body with a JSON error", async () => {
    const res = await uploadPost(new Request("http://x/api/upload", { method: "POST", body: "nope" }));
    expect(res.status).toBe(400);
    expect((await res.json()).errors[0].code).toBe("BAD_REQUEST");
  });

  it("/api/upload reports an unreadable or invalid roster as 422 without touching the database", async () => {
    const form = new FormData();
    form.set("file", new File(["not,a,workbook"], "roster.xlsx"));
    const res = await uploadPost(new Request("http://x/api/upload", { method: "POST", body: form }));
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.ok).toBe(false);
    expect(json.errors.map((e: { code: string }) => e.code)).toContain("MISSING_SHEET");
  });
});
