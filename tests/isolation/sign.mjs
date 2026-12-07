// node tests/isolation/sign.mjs <botToken> <telegramUserId> — initData Mini App, підписані цим токеном.
import { createHmac } from "node:crypto";

const [token, id] = process.argv.slice(2);
const params = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: Number(id), first_name: "T" }) });
const check = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join("\n");
const secret = createHmac("sha256", "WebAppData").update(token).digest();
params.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
process.stdout.write(params.toString());
