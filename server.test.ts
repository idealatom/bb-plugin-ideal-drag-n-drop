import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { afterAll, expect, it, vi } from "vitest";
import plugin, { dragFile, type DragFile } from "./server";

vi.mock("node:child_process", () => ({
  execFile: vi.fn((_file: string, _args: string[], done: (error: null, stdout: string) => void) => done(null, "")),
}));

const dataDir = await mkdtemp(join(tmpdir(), "ideal-drag-n-drop-test-"));
await mkdir(join(dataDir, "attachments", "p1"), { recursive: true });
await writeFile(join(dataDir, "attachments", "p1", "---1-x.xlsx"), "sheet");
// The named copies go to the temporary folder: keep them in the test's own, the only folder it removes.
vi.stubEnv("TMPDIR", dataDir);
afterAll(() => rm(dataDir, { recursive: true, force: true }));

// The SDK's fake host needs a native SQLite module; the handlers need only these calls.
let attachFile!: (file: DragFile) => Promise<null>;
let isFolder!: (file: DragFile) => Promise<boolean>;
plugin({
  rpc: {
    register: (_contract: unknown, handlers: { attachFile: typeof attachFile; isFolder: typeof isFolder }) => ({ attachFile, isFolder } = handlers),
  },
  log: { error: () => {} },
  sdk: {
    system: { config: async () => ({ dataDir, primaryHostId: "host_mac" }) },
    threads: { get: async ({ threadId }: { threadId: string }) => ({ environmentId: threadId === "thr_server" ? null : `env_${threadId}` }) },
    environments: { get: async ({ environmentId }: { environmentId: string }) => ({ hostId: environmentId === "env_thr_remote" ? "host_vm" : "host_mac" }) },
  },
} as unknown as BbPluginApi);
const harness = {
  callRpc: (method: "attachFile" | "isFolder", file: DragFile) => (method === "attachFile" ? attachFile : isFolder)(file),
};

/** What each osascript run was given after its script: the marker and the file, behind `--`, as a marker may start with a dash. */
const dragged = () => vi.mocked(execFile).mock.calls.map((call) => (call[1] as string[]).slice(-3));

it("puts an upload on the drag under its original name, and a file of a thread on this Mac as it is", async () => {
  await harness.callRpc("attachFile", { path: "---1-x.xlsx", name: "Отчёт.xlsx", projectId: "p1" });
  await harness.callRpc("attachFile", { path: dataDir, threadId: "thr_local" });
  await harness.callRpc("attachFile", { path: dataDir, threadId: "thr_server" });
  await harness.callRpc("attachFile", { path: dataDir, threadId: null });
  const [[dashes, marker, copy], ...files] = dragged();
  expect([dashes, marker]).toEqual(["--", "---1-x.xlsx"]);
  expect(copy!.startsWith(`${dataDir}/bb-ideal-drag-n-drop-`)).toBe(true);
  expect(basename(copy!)).toBe("Отчёт.xlsx");
  expect(await readFile(copy!, "utf8")).toBe("sheet");
  expect(files).toEqual(Array(3).fill(["--", dataDir, dataDir]));
});

it("puts a direct host link on the Mac drag only for the local machine", async () => {
  vi.mocked(execFile).mockClear();
  const path = join(dataDir, "attachments", "p1", "---1-x.xlsx");
  const local = dragFile.parse({ path, hostId: "host_mac" });
  const remote = dragFile.parse({ path, hostId: "host_vm" });
  await harness.callRpc("attachFile", local);
  await expect(harness.callRpc("attachFile", remote)).rejects.toThrow("on another machine");
  await expect(harness.callRpc("isFolder", remote)).rejects.toThrow("on another machine");
  expect(dragged()).toEqual([["--", path, path]]);
});

it("refuses a path outside the project's uploads, a file on another machine, and a missing file", async () => {
  vi.mocked(execFile).mockClear();
  await expect(harness.callRpc("attachFile", { path: "../p2/secret", projectId: "p1" })).rejects.toThrow("Not an upload");
  await expect(harness.callRpc("attachFile", { path: dataDir, threadId: "thr_remote" })).rejects.toThrow("on another machine");
  await expect(harness.callRpc("attachFile", { path: "missing.png", projectId: "p1" })).rejects.toThrow("File not found");
  expect(dragged()).toEqual([]);
  // The RPC layer turns away a project id or an upload path that is not one.
  for (const file of [{ path: "x.png", projectId: "../p2" }, { path: "/etc/hosts", projectId: "p1" }]) {
    expect(dragFile.safeParse(file).success).toBe(false);
  }
});

it("tells a folder from a file, on this Mac only", async () => {
  expect(await harness.callRpc("isFolder", { path: dataDir, threadId: "thr_local" })).toBe(true);
  expect(await harness.callRpc("isFolder", { path: "---1-x.xlsx", projectId: "p1" })).toBe(false);
  await expect(harness.callRpc("isFolder", { path: dataDir, threadId: "thr_remote" })).rejects.toThrow("on another machine");
});
