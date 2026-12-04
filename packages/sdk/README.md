# @kivicom/central-sdk

Клієнт API v1 Central Platform. Node 20+, ESM, без runtime-залежностей.

```ts
const central = createEntitlementClient({
  baseUrl: "https://central.example",
  credential: process.env.CENTRAL_CREDENTIAL!,
  instanceId: process.env.CENTRAL_INSTANCE_ID!,
  productSlug: "beautytech",
  publicKeys: { "2026-12": TRUSTED_PUBLIC_KEY_PEM },
  store: fileStore("/data/entitlements.json"),
});
await central.start();
```

## Правила для продукту
- Нова платна операція: `canStartNew(feature)`.
- Читання, експорт, завершення наявних зобов'язань і критичні нагадування **не повинні залежати від режиму**. Без жодного snapshot (`source: "none"`) `has()` повертає `false`, тому наявні дані не ховай за цією перевіркою.
- `publicKeys` задаються під час збирання чи деплою. З Central по мережі їх не завантажуй.
- Ключ старої offline-ліцензії лишай у `publicKeys`, доки він не скомпрометований.
- Serverless: замість `start()` викликай `refreshIfStale()` і передай власний `Store` (файлова система там тимчасова).

## Збирання
`npm run sdk:pack` у корені `central-platform` створює `.tgz`.
