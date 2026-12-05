// Демо-компонент: health відповідає 200, лише коли власна БД приймає з'єднання.
import { createServer } from "node:http";
import { connect } from "node:net";

const database = new URL(process.env.DATABASE_URL);
createServer((_, response) => {
  const socket = connect(Number(database.port), database.hostname);
  const reply = (status) => {
    socket.destroy();
    response.writeHead(status).end(`${process.env.APP_TITLE}\n`);
  };
  socket.once("connect", () => reply(200)).once("error", () => reply(503));
}).listen(3000);
