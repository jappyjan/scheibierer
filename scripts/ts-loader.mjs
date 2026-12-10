// Lets `node --test` run the TypeScript sources directly (Node >= 22.18):
// resolves extensionless relative imports and the "@/" path alias.
import { register } from "node:module";
import { pathToFileURL } from "node:url";

const srcUrl = pathToFileURL(`${process.cwd()}/src/`).href;

register(
  "data:text/javascript," +
    encodeURIComponent(`
const SRC = ${JSON.stringify(srcUrl)};
export async function resolve(specifier, context, next) {
  if (specifier.startsWith("@/")) specifier = SRC + specifier.slice(2);
  try {
    return await next(specifier, context);
  } catch (error) {
    for (const suffix of [".ts", ".tsx", ".js", "/index.ts"]) {
      try {
        return await next(specifier + suffix, context);
      } catch {}
    }
    throw error;
  }
}`),
);
