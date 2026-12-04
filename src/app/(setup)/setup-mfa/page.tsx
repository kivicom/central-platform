import { requireMfaSetup } from "@/modules/auth/guards";
import { SetupForm } from "./setup-form";

export default async function SetupMfaPage() {
  await requireMfaSetup();
  return (
    <main>
      <h1>Увімкни двофакторну автентифікацію</h1>
      <p>Без MFA доступ до платформи закритий.</p>
      <SetupForm />
    </main>
  );
}
