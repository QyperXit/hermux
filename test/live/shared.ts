import { createdPanes } from "./created-panes";

export const herdrBin = process.env.HERDR_BIN_PATH || "herdr";

export const results: { check: string; ok: boolean; detail?: unknown }[] = [];
export const check = (name: string, ok: boolean, detail?: unknown) => {
  results.push({ check: name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`);
};
export const sleep = (ms: number) => Bun.sleep(ms);

export const guard = createdPanes();

export function herdr(args: string[]) {
  const result = Bun.spawnSync([herdrBin, ...guard.herdrArgs(args)]);
  return { exit: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

export const tabIds = () => (JSON.parse(herdr(["tab", "list"]).stdout).result.tabs as { tab_id: string }[]).map((tab) => tab.tab_id).sort();
export const agentOf = (pane: string) => JSON.parse(herdr(["agent", "get", pane]).stdout || "{}")?.result?.agent;
