import { NextResponse, type NextRequest } from "next/server";
import {
  SESSION_COOKIE,
  isAuthEnabled,
  verifySessionToken,
} from "@/server/auth";

/**
 * Sends visitors without a valid session to the login page. API routes are
 * excluded here (they check the session themselves) because Next.js would
 * otherwise buffer large model uploads in memory for the proxy.
 */
export async function proxy(request: NextRequest) {
  if (!isAuthEnabled()) return NextResponse.next();
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (await verifySessionToken(token)) return NextResponse.next();

  const next = request.nextUrl.pathname + request.nextUrl.search;
  // nextUrl is derived from the incoming Host header, so this also works
  // behind reverse proxies.
  const target = request.nextUrl.clone();
  target.pathname = "/login";
  target.search = next === "/" ? "" : `?next=${encodeURIComponent(next)}`;
  return NextResponse.redirect(target, 303);
}

export const config = {
  matcher: ["/((?!api/|login|_next/static|_next/image|favicon.ico).*)"],
};
