import { Nav } from "./nav";

/** Лише меню. Права перевіряє кожна сторінка сама через requireOwner. */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="shell">
      <Nav />
      <div className="content">{children}</div>
    </div>
  );
}
