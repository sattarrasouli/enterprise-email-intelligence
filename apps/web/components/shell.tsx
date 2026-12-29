"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { createContext, type ReactNode, Suspense, useContext } from "react";
import { api, type Me } from "../lib/api";
import { useData } from "../lib/hooks";
import { Failure, Loading } from "./ui";

const MeContext = createContext<Me | null>(null);
const ReloadContext = createContext<() => Promise<void>>(async () => {});
/** Loads again what `useMe` gives. */
export const useReloadMe = () => useContext(ReloadContext);
export function useMe(): Me {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe outside Shell");
  return me;
}

const PAGES = [
  { href: "/", name: "Inbox" },
  { href: "/digests", name: "Digests" },
  { href: "/mailboxes", name: "Mailboxes" },
  { href: "/quality", name: "Quality check" },
  { href: "/account", name: "Your data" },
];
const ADMIN_PAGES = [
  { href: "/people", name: "People" },
  { href: "/settings", name: "Settings" },
  { href: "/usage", name: "Models and cost" },
  { href: "/audit", name: "Audit log" },
];

/** What the server reports in the address after a trip to Google. */
function Notice() {
  const params = useSearchParams();
  if (params.get("connected")) return <p className="done" role="status">Mailbox connected. The first messages appear within a few minutes.</p>;
  return <Failure code={params.get("error") ?? undefined} />;
}

function SignIn() {
  return (
    <main className="sign-in">
      <h1>Email intelligence</h1>
      <p>
        Your mail, sorted and summarized, with every personal detail <span className="seal">sealed</span> before any
        model reads it.
      </p>
      <Suspense><Notice /></Suspense>
      <a className="button" href="/api/auth/login">Sign in with Google</a>
    </main>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { data: me, error, reload } = useData<Me>("/me");
  const pathname = usePathname();
  if (error === "signed_out") return <SignIn />;
  if (!me) return <main className="sign-in">{error ? <Failure code={error} /> : <Loading />}</main>;

  const nav = (pages: typeof PAGES) =>
    pages.map(({ href, name }) => (
      <Link key={href} href={href} aria-current={pathname === href ? "page" : undefined}>{name}</Link>
    ));
  const signOut = async () => {
    await api("/auth/logout", "POST").catch(() => {});
    window.location.assign("/");
  };
  return (
    <ReloadContext value={reload}><MeContext value={me}>
      <div className="frame">
        <aside>
          <p className="brand">Email intelligence</p>
          <nav aria-label="Pages">
            {nav(PAGES)}
            {me.role !== "member" && <div className="nav-group" role="group" aria-label="Organization">{nav(ADMIN_PAGES)}</div>}
          </nav>
          <div className="who">
            <span title={me.email}>{me.email}</span>
            <button className="link" onClick={() => void signOut()}>Sign out</button>
          </div>
        </aside>
        <main>
          <Suspense><Notice /></Suspense>
          {children}
        </main>
      </div>
    </MeContext></ReloadContext>
  );
}
