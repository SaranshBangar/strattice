"use client";
import { usePathname } from "next/navigation";

export function MainContainer({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "";
  const isAdminRoute = pathname === "/admin" || pathname.startsWith("/admin/");
  return (
    <main
      id="main"
      className={`mx-auto px-4 py-10 ${isAdminRoute ? "max-w-7xl" : "max-w-5xl"}`}
    >
      {children}
    </main>
  );
}
