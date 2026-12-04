import { redirect } from "next/navigation";
import { requireOwner } from "@/modules/auth/guards";

export default async function Home() {
  await requireOwner();
  redirect("/dashboard");
}
