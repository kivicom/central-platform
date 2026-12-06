// Власна БД компонента. Її ресурси рахуються в ємність сервера разом із компонентом.
export const DATABASES = {
  postgres: { image: "postgres:17-alpine", cpuMillis: 500, memoryMb: 256, diskMb: 1024 },
  mongo: { image: "mongo:7", cpuMillis: 500, memoryMb: 384, diskMb: 2048 },
} as const;
