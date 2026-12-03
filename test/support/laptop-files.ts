import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../server/app";
import type { Files } from "../../server/files";
import { createHerdr } from "../../server/herdr";
import type { Pictures } from "../../server/pictures";
import { FILE_HEADER } from "../../web/file-rules.js";
import { WEB } from "./agents";
import { cleanupAfterTests } from "./cleanup";
import { ALLOWED_LOGIN } from "./http";
import type { Bytes } from "./uploads";

export type Options = { login?: string | null; site?: string; method?: string; header?: string | null; info?: boolean };

export const removeAfterTests = (folder: string) => cleanupAfterTests(() => rmSync(folder, { recursive: true, force: true }));

export function serve(route: "files" | "pictures", parts: { files?: Files; pictures?: Pictures }) {
  const app = createApp({ herdr: createHerdr("/nonexistent/herdr"), allowedLogin: ALLOWED_LOGIN, webRoot: WEB, ...parts });
  const request = (query: string, { login = ALLOWED_LOGIN, site, method = "GET", header = route === "files" ? "1" : null, info = false }: Options = {}) => {
    const headers = new Headers();
    if (login !== null) headers.set("Tailscale-User-Login", login);
    if (site !== undefined) headers.set("sec-fetch-site", site);
    if (header !== null) headers.set(FILE_HEADER, header);
    return app(new Request(`http://127.0.0.1:8787/api/${route}${info ? "/info" : ""}${query}`, { method, headers }));
  };
  return {
    app,
    request,
    get: (path: string, options?: Options) => request(`?path=${encodeURIComponent(path)}`, options),
    info: (path: string, options?: Options) => request(`?path=${encodeURIComponent(path)}`, { ...options, info: true }),
  };
}

export function makeLaptopFolders(prefix: string, standIn: () => Bytes | string) {
  const scratch = mkdtempSync(join(tmpdir(), prefix));
  removeAfterTests(scratch);
  const home = join(scratch, "home");
  const tmp = join(scratch, "tmp");
  const outside = join(scratch, "outside");
  for (const dir of [home, tmp, outside]) mkdirSync(dir);
  const put = (path: string, bytes: Bytes | string = standIn()) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, bytes);
    return path;
  };
  const listing = () => readdirSync(scratch, { recursive: true }).map(String).sort();
  return { scratch, home, tmp, outside, put, listing };
}
