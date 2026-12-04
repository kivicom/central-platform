const server = new URL(process.env.TEST_DATABASE_SERVER ?? "postgresql://central:central-local-only@localhost:5433");

// Лише localhost: тести пишуть у базу довільні дані.
if (!["localhost", "127.0.0.1"].includes(server.hostname) || server.search) {
  throw new Error("TEST_DATABASE_SERVER має вказувати на localhost без параметрів");
}

// Нова база на кожен прогін, тому стан попередніх запусків не впливає.
server.pathname = `/central_${Date.now()}_test`;

export const testEnv = {
  DATABASE_URL: server.toString(),
  BETTER_AUTH_SECRET: "test-only-secret-0123456789-0123456789",
  BETTER_AUTH_URL: "http://localhost:3000",
  ALLOWED_IMAGE_PREFIXES: "ghcr.io/kivicom/",
};
