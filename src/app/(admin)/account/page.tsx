import { db } from "@/lib/db";
import { MIN_PASSWORD_LENGTH } from "@/modules/auth/auth";
import { requireOwner } from "@/modules/auth/guards";
import { Nav } from "../nav";
import { revokeOtherSessions, updateProfile } from "./actions";
import { PasswordForm } from "./password-form";

export default async function AccountPage() {
  const { user, session } = await requireOwner();
  const sessions = await db.session.findMany({
    where: { userId: user.id, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
    select: { id: true, createdAt: true, ipAddress: true, userAgent: true },
  });

  return (
    <>
      <Nav />
      <main>
        <h1>Акаунт</h1>
        <p>{user.email}</p>
        <form action={updateProfile}>
          <label>
            Ім&apos;я
            <input name="name" defaultValue={user.name} maxLength={100} required />
          </label>
          <button>Зберегти</button>
        </form>

        <h2>Пароль</h2>
        <PasswordForm minLength={MIN_PASSWORD_LENGTH} />

        <h2>Активні сесії</h2>
        <ul>
          {sessions.map((s) => (
            <li key={s.id}>
              {s.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC · {s.ipAddress || "IP невідомий"} ·{" "}
              {s.userAgent || "—"} {s.id === session.id && <strong>(поточна)</strong>}
            </li>
          ))}
        </ul>
        <form action={revokeOtherSessions}>
          <button>Відкликати всі інші сесії</button>
        </form>
      </main>
    </>
  );
}
