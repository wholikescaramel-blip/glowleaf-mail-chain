// One-time helper: gets a Gmail refresh token for the sender account and stores it in .env.local (git-ignored).
// Usage: node scripts/get-refresh-token.mjs
// It prints a consent URL, waits for Google to redirect to http://localhost:<port>, exchanges the code, and appends
// GOOGLE_REFRESH_TOKEN to .env.local. The token itself is never printed.
import { appendFileSync, readFileSync } from "node:fs";
import http from "node:http";
import { google } from "googleapis";

const envText = readFileSync(".env.local", "utf8");
const env = Object.fromEntries(
  envText.split(/\r?\n/).filter((l) => l.includes("=") && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
const PORT = 53682;
const redirect = `http://localhost:${PORT}`;
const oauth = new google.auth.OAuth2(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, redirect);
const url = oauth.generateAuthUrl({
  access_type: "offline",
  prompt: "consent",
  login_hint: env.GMAIL_SENDER,
  scope: ["https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/gmail.readonly"],
});

const server = http.createServer(async (req, res) => {
  const code = new URL(req.url, redirect).searchParams.get("code");
  if (!code) { res.end("Waiting for Google..."); return; }
  try {
    const { tokens } = await oauth.getToken(code);
    if (!tokens.refresh_token) throw new Error("Google returned no refresh token (revoke the app's access and retry).");
    appendFileSync(".env.local", `GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}\n`);
    res.end("Done. You can close this tab and return to Claude.");
    console.log("REFRESH_TOKEN_SAVED");
  } catch (e) {
    res.end("Failed: " + e.message);
    console.log("FAILED " + e.message);
  }
  server.close();
  setTimeout(() => process.exit(0), 200); // done: do not wait for the safety timeout
});
server.listen(PORT, () => console.log("OPEN_THIS_URL " + url));
setTimeout(() => { console.log("TIMEOUT"); process.exit(1); }, 10 * 60 * 1000);
