// Заглушка api.telegram.org лише для тесту: бот не стартує, якщо getMe не відповідає.
import { createServer } from "node:https";
import { readFileSync } from "node:fs";

const tls = { key: readFileSync("/tg/key.pem"), cert: readFileSync("/tg/cert.pem") };
const me = { id: 1, is_bot: true, first_name: "Test", username: "bt02_test_bot" };

createServer(tls, (req, res) => {
  const method = req.url.split("/").pop().split("?")[0];
  const send = (result) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, result }));
  if (method === "getMe") return send(me);
  // Long polling: не крутити цикл, а чекати, як справжній Telegram.
  if (method === "getUpdates") return setTimeout(() => send([]), 20000);
  if (method === "sendMessage") return send({ message_id: 1, date: 0, chat: { id: 1, type: "private" }, text: "" });
  return send(true);
}).listen(443);
