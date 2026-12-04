import { requireOwner } from "@/modules/auth/guards";
import { Nav } from "../nav";

export default async function DashboardPage() {
  const { user } = await requireOwner();
  return (
    <>
      <Nav />
      <main>
        <h1>Огляд</h1>
        <p>Вітаю, {user.name}. Каталог продуктів і показники з&apos;являться в наступних задачах.</p>
      </main>
    </>
  );
}
