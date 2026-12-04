import { generateKeyPairSync } from "node:crypto";
import { writeFileSync } from "node:fs";

const path = process.argv[2];
if (!path) {
  console.error("Використання: npm run signing-key:generate -- <файл поза репозиторієм>");
  process.exit(1);
}
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
// wx: наявний ключ не перезаписується. Private key у консоль не виводиться.
writeFileSync(path, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
console.log(`Private key: ${path}\nPublic key для SDK:\n${publicKey.export({ type: "spki", format: "pem" })}`);
