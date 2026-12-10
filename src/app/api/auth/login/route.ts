import { NextResponse } from "next/server";
import {
  SESSION_COOKIE,
  checkPassword,
  clearLoginFailures,
  clientAddress,
  createSessionToken,
  isAuthEnabled,
  isLoginBlocked,
  recordLoginFailure,
  sessionTtlSeconds,
} from "@/server/auth";
import { isAllowedOrigin } from "@/server/http";
import { Console } from "@/utils/console";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function redirectTo(path: string) {
  // Relative redirect: keeps working behind reverse proxies.
  return new NextResponse(null, { status: 303, headers: { Location: path } });
}

function safeNextPath(value: FormDataEntryValue | null): string {
  // Only allow local paths, never "//host" or "/\host" style open redirects.
  if (typeof value !== "string" || !/^\/(?![/\\])[\w\-./?=&%]*$/.test(value)) {
    return "/";
  }
  return value;
}

function isHttps(request: Request) {
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  return proto ? proto === "https" : new URL(request.url).protocol === "https:";
}

export async function POST(request: Request) {
  if (!isAuthEnabled()) return redirectTo("/");
  if (!isAllowedOrigin(request)) {
    return new NextResponse("Request origin not allowed", { status: 403 });
  }

  const address = clientAddress(request);
  if (isLoginBlocked(address)) {
    return redirectTo("/login?error=blocked");
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return redirectTo("/login?error=invalid");
  }
  const password = formData.get("password");
  const next = safeNextPath(formData.get("next"));

  if (
    typeof password !== "string" ||
    password.length > 1024 ||
    !(await checkPassword(password))
  ) {
    recordLoginFailure(address);
    Console.warn("Failed login attempt from", address);
    // Slow down guessing a little more.
    await new Promise((resolve) => setTimeout(resolve, 500));
    return redirectTo(`/login?error=invalid&next=${encodeURIComponent(next)}`);
  }

  clearLoginFailures(address);
  const response = redirectTo(next);
  response.cookies.set(SESSION_COOKIE, await createSessionToken(), {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps(request),
    path: "/",
    maxAge: sessionTtlSeconds(),
  });
  return response;
}
