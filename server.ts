import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { promisify } from "node:util";
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

/** The name to give the file when it differs from its own, such as an upload's original name. */
const name = z
  .string()
  .regex(/^(?!\.\.?$)[^/]+$/)
  .optional();

export const dragFile = z.union([
  /** A direct link to a machine's file, independent of the thread in view. */
  z.object({ path: z.string().startsWith("/"), name, hostId: z.string().regex(/^[\w-]+$/) }).strict(),
  /** A file on the machine of the thread that shows it; `null` when no thread shows it. */
  z.object({ path: z.string().startsWith("/"), name, threadId: z.string().nullable() }).strict(),
  /** An upload, by its path among the project's uploads. */
  z.object({ path: z.string().regex(/^[^/]/), name, projectId: z.string().regex(/^[\w-]+$/) }).strict(),
]);
export type DragFile = z.infer<typeof dragFile>;

export const rpcContract = defineRpcContract({
  attachFile: { input: dragFile, output: z.null() },
  isFolder: { input: dragFile, output: z.boolean() },
});

/**
 * bb's window has just started dragging `marker` as plain text. Waits for that text to reach the
 * system-wide drag pasteboard, then replaces it with `file`, so the drop target gets a real file.
 */
const ATTACH_FILE = `
ObjC.import("AppKit");

function run([marker, file]) {
  const pasteboard = $.NSPasteboard.pasteboardWithName($.NSPasteboardNameDrag);
  const deadline = Date.now() + 2000;
  while (ObjC.unwrap(pasteboard.stringForType($.NSPasteboardTypeString)) !== marker) {
    if (Date.now() > deadline) throw new Error("the drag never reached the pasteboard");
    delay(0.005);
  }
  pasteboard.clearContents;
  if (!pasteboard.writeObjects($([$.NSURL.fileURLWithPath(file)]))) throw new Error("the pasteboard refused the file");
  // AppKit sends the write from the run loop; without this pass it is often lost on exit.
  $.NSRunLoop.currentRunLoop.runModeBeforeDate($.NSDefaultRunLoopMode, $.NSDate.distantPast);
}
`;

/**
 * A copy of `path` called `name` in a folder of its own, for apps that keep a dropped file's name. On APFS the copy is
 * a clone. A new folder each time: the drop target may open the copy and change it, and macOS clears the temporary folder.
 */
async function copyNamed(path: string, name: string) {
  const copy = join(await mkdtemp(join(tmpdir(), "bb-ideal-drag-n-drop-")), name);
  await copyFile(path, copy, constants.COPYFILE_FICLONE);
  return copy;
}

export default function plugin(bb: BbPluginApi) {
  /** Where `file` is on this Mac, which runs the bb server and the drag. */
  async function localPath(file: DragFile) {
    const { dataDir, primaryHostId } = await bb.sdk.system.config();
    if ("projectId" in file) {
      // bb keeps uploads per project in its data directory, on this Mac whatever machine the thread runs on.
      const uploads = join(dataDir, "attachments", file.projectId);
      const path = join(uploads, file.path);
      if (!path.startsWith(`${uploads}${sep}`)) {
        throw new experimental_PluginRpcRefusal({ code: "invalid", message: `Not an upload: ${file.path}` });
      }
      return path;
    }
    let hostId = primaryHostId;
    if ("hostId" in file) {
      hostId = file.hostId;
    } else if (file.threadId !== null) {
      // A thread without an environment runs on the bb server.
      const { environmentId } = await bb.sdk.threads.get({ threadId: file.threadId });
      if (environmentId !== null) hostId = (await bb.sdk.environments.get({ environmentId })).hostId;
    }
    if (hostId !== primaryHostId) {
      throw new experimental_PluginRpcRefusal({ code: "forbidden", message: `${file.path} is on another machine` });
    }
    return file.path;
  }

  bb.rpc.register(rpcContract, {
    async attachFile(file) {
      const path = await localPath(file);
      try {
        await stat(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        throw new experimental_PluginRpcRefusal({ code: "not_found", message: `File not found: ${path}` });
      }
      try {
        const dropped = file.name === undefined || file.name === basename(path) ? path : await copyNamed(path, file.name);
        // The app dragged `file.path` as text; Chromium puts it on the pasteboard before this process starts.
        // `--`: bb stores some uploads under names that start with a dash.
        await promisify(execFile)("/usr/bin/osascript", ["-l", "JavaScript", "-e", ATTACH_FILE, "--", file.path, dropped]);
      } catch (error) {
        bb.log.error(`attachFile failed: ${(error as { stderr?: string }).stderr || error}`);
        throw new Error(`Could not attach the file to the drag: ${path}`);
      }
      return null;
    },
    // For the drag's icon: a link to a folder looks like a link to a file without an extension.
    async isFolder(file) {
      return (await stat(await localPath(file))).isDirectory();
    },
  });
}
