import { redirect } from "next/navigation";
import { Printer as PrinterIcon } from "lucide-react";
import { isAuthEnabled } from "@/server/auth";

export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  invalid: "Falsches Passwort | Wrong password",
  blocked:
    "Zu viele Versuche, bitte später erneut versuchen | Too many attempts, please try again later",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isAuthEnabled()) redirect("/");
  const params = await searchParams;
  const error = typeof params.error === "string" ? ERRORS[params.error] : null;
  const next = typeof params.next === "string" ? params.next : "/";

  return (
    <main className="flex min-h-dvh items-center justify-center bg-gray-50 px-4">
      <form
        method="post"
        action="/api/auth/login"
        className="w-full max-w-sm space-y-5 rounded-lg bg-white p-6 shadow-sm"
      >
        <div className="flex items-center gap-3">
          <PrinterIcon className="h-7 w-7 text-blue-600" />
          <h1 className="text-xl font-bold text-gray-900">Scheibierer 4000</h1>
        </div>
        <input type="hidden" name="next" value={next} />
        <div>
          <label
            htmlFor="password"
            className="mb-1 block text-sm font-medium text-gray-700"
          >
            Passwort | Password
          </label>
          <input
            id="password"
            name="password"
            type="password"
            required
            autoFocus
            autoComplete="current-password"
            className="h-11 w-full rounded-md border border-gray-300 px-3 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
        <button
          type="submit"
          className="w-full rounded-md bg-blue-600 px-4 py-3 font-medium text-white hover:bg-blue-700"
        >
          Anmelden | Log in
        </button>
      </form>
    </main>
  );
}
