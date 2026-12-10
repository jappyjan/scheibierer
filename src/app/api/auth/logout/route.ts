import { NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/server/auth";
import { isAllowedOrigin } from "@/server/http";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!isAllowedOrigin(request)) {
    return new NextResponse("Request origin not allowed", { status: 403 });
  }
  const response = new NextResponse(null, {
    status: 303,
    headers: { Location: "/login" },
  });
  response.cookies.set(SESSION_COOKIE, "", { path: "/", maxAge: 0 });
  return response;
}
