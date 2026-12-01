// Asks for a Gemini API key (hidden input), tests it against your configured models, and saves it to .env.local
// only if Gemini accepts it. The key is never printed. Usage:  node scripts/set-gemini-key.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { GoogleGenAI } from "@google/genai";

const ENV = ".env.local";

function ask(prompt) {
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let buf = "";
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === "\r" || c === "\n" || c === "\u0004") {
          stdin.setRawMode?.(false);
          stdin.pause();
          stdin.removeListener("data", onData);
          process.stdout.write("\n");
          return resolve(buf.trim());
        }
        if (c === "\u0003") process.exit(130);
        if (c === "\u007f" || c === "\b") buf = buf.slice(0, -1);
        else buf += c;
      }
    };
    stdin.on("data", onData);
  });
}

const text = readFileSync(ENV, "utf8");
const get = (k) => text.split(/\r?\n/).find((l) => l.startsWith(k + "="))?.slice(k.length + 1).trim() ?? "";
const primary = get("GEMINI_MODEL");
const fallbacks = get("GEMINI_FALLBACK_MODELS").split(",").map((m) => m.trim()).filter(Boolean);
const models = [primary, ...fallbacks].filter(Boolean);
if (models.length === 0) { console.error("No GEMINI_MODEL in .env.local."); process.exit(1); }

const key = await ask("Paste your new Gemini API key (nothing will show as you type), then press Enter: ");
if (!key) { console.error("No key entered. Nothing changed."); process.exit(1); }

const ai = new GoogleGenAI({ apiKey: key, httpOptions: { retryOptions: { attempts: 1 } } });
const why = (e) => {
  const m = String(e?.message ?? e);
  if (/API key not valid|API_KEY_INVALID|PERMISSION_DENIED|\b403\b/.test(m)) return "key rejected by Google";
  if (/\b429\b|RESOURCE_EXHAUSTED/.test(m)) return "rate limited (the key itself looks accepted)";
  if (/\b503\b|UNAVAILABLE/.test(m)) return "model busy (the key itself looks accepted)";
  if (/\b404\b|not found|no longer available/i.test(m)) return "model name not available to this key";
  if (/abort|timeout/i.test(m)) return "timed out";
  return m.slice(0, 80);
};

console.log("\nTesting " + models.length + " model(s) with a real request each...");
let works = 0, rejected = 0;
for (const model of models) {
  const t = Date.now();
  try {
    const r = await ai.models.generateContent({
      model,
      contents: 'Reply with JSON {"ok":true}',
      config: { abortSignal: AbortSignal.timeout(15000), responseMimeType: "application/json", responseJsonSchema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] } },
    });
    JSON.parse(r.text ?? "{}");
    works++;
    console.log(`  OK      ${model.padEnd(26)} ${((Date.now() - t) / 1000).toFixed(1)}s  (structured JSON output works)`);
  } catch (e) {
    const reason = why(e);
    if (reason.startsWith("key rejected")) rejected++;
    console.log(`  FAILED  ${model.padEnd(26)} ${reason}`);
  }
}

if (works === 0) {
  console.log(rejected > 0 ? "\nGoogle rejected this key. Nothing was saved." : "\nCould not confirm the key works right now (busy or rate limited). Nothing was saved. Try again in a minute.");
  process.exit(1);
}

const nl = text.includes("\r\n") ? "\r\n" : "\n";
const lines = text.split(/\r?\n/);
const i = lines.findIndex((l) => l.startsWith("GEMINI_API_KEY="));
if (i >= 0) lines[i] = "GEMINI_API_KEY=" + key; else lines.push("GEMINI_API_KEY=" + key);
writeFileSync(ENV, lines.join(nl));
console.log(`\nThe key works with ${works} of ${models.length} model(s) and is saved in .env.local (it was not printed).`);
console.log("Next: put the same key in Vercel (Project > Settings > Environment Variables > GEMINI_API_KEY), then redeploy.");
