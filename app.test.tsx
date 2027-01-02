// @vitest-environment jsdom
import { loadPluginApp, renderSlot, type PluginRpcTestHandlers } from "@get-bb/plugin-sdk/testing/app";
import { waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import type { ComposerAttachment, PluginComposerScope } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const app = await loadPluginApp(() => import("./app"));
const overlay = app.appOverlays[0]!;
const messageFiles = app.messageActions[0]!;
const marker = app.composerCustomizations[0]!.banners![0]!;
const folders = ["/Users/me/папка 2/", "/Users/me/папка"];
const rpc: PluginRpcTestHandlers<typeof rpcContract> = { attachFile: () => null, isFolder: ({ path }) => folders.includes(path) };
const DRAG_FILE_TYPE = "application/x-bb-ideal-drag-n-drop";

/** The chips the drags showed, as Chromium saw them when each drag started. */
const chips: { name: string; icon: string | null; onPage: boolean; x: number }[] = [];

/** The thumbnails the drags of images showed. */
const thumbnails: { style: CSSStyleDeclaration; onPage: boolean }[] = [];

// jsdom has no animations.
const animate = vi.fn();
Element.prototype.animate = animate;

/** What the plate over a composer says; null without one. */
const plate = () => Array.from(document.body.children).find((element) => element.textContent!.startsWith("Attach"))?.textContent ?? null;

afterEach(() => {
  document.body.innerHTML = "";
  animate.mockClear();
  chips.length = 0;
  thumbnails.length = 0;
  vi.useRealTimers();
  vi.mocked(toast.error).mockClear();
});

/** Fires a drag event whose `dataTransfer` is a plain map, as jsdom has no DataTransfer. */
function fire(target: Element, type: string, data = new Map<string, string>(), fields: { relatedTarget?: null } = {}) {
  const dataTransfer = {
    get types() {
      return Array.from(data.keys());
    },
    clearData: () => data.clear(),
    setData: (format: string, value: string) => data.set(format, value),
    getData: (format: string) => data.get(format) ?? "",
    /** Under "Files", the map holds how many there are. */
    get items() {
      const files = Array.from({ length: Number(data.get("Files") ?? 0) }, () => ({ kind: "file" }));
      return [...files, ...Array.from(data.keys(), () => ({ kind: "string" }))];
    },
    setDragImage: (chip: Element, x: number) => {
      if (chip instanceof HTMLCanvasElement) return void thumbnails.push({ style: chip.style, onPage: chip.isConnected });
      const icon = chip.firstElementChild!.getAttribute("data-icon");
      chips.push({ name: chip.lastElementChild!.textContent!, icon, onPage: chip.isConnected, x });
    },
  };
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer }, fields);
  target.dispatchEvent(event);
  return event;
}

/** Presses on `target` and starts dragging it; returns what the drag carries, starting from `initial`. */
function drag(target: Element, initial: Record<string, string> = {}) {
  fire(target, "pointerdown");
  const data = new Map(Object.entries(initial));
  fire(target, "dragstart", data);
  return data;
}

/** The file a drag carries for bb, or what it carries when it is not a file. */
function carried(data: Map<string, string>) {
  const file = data.get(DRAG_FILE_TYPE);
  if (file === undefined) return Object.fromEntries(data);
  expect(data.get("text/plain")).toBe(JSON.parse(file).path);
  return JSON.parse(file);
}

function dragLink(href: string) {
  const link = document.createElement("a");
  link.href = href;
  link.innerHTML = "<span>link</span>";
  document.body.append(link);
  return drag(link.firstElementChild!, { "text/uri-list": href });
}

/** Tells the plugin the files of a user message, as bb does while drawing it. */
function drawMessage(id: string, attachments: { path: string; name: string; type?: "localFile" | "localImage" }[]) {
  const message = { id, threadId: "thr_1", role: "user", experimental_attachments: attachments.map((file) => ({ type: "localFile", ...file })) };
  expect(messageFiles.experimental_item!({ message, data: "p1" } as never)).toBeNull();
}

it("drags the file or folder behind a chat link and leaves other links alone", () => {
  const slot = renderSlot(overlay, {}, { rpc, context: { threadId: "thr_1" } });
  for (const href of ["https://example.com/report.md", "/projects/p1/threads/t1"]) {
    expect(carried(dragLink(href))).toEqual({ "text/uri-list": href });
  }
  const paths = ["/Users/me/отчёт #1.pdf", "/Users/me/папка 2/", "/tmp/LICENSE"];
  const hrefs = ["file:///Users/me/%D0%BE%D1%82%D1%87%D1%91%D1%82%20%231.pdf#L12", "/Users/me/%D0%BF%D0%B0%D0%BF%D0%BA%D0%B0%202/", "/tmp/LICENSE"];
  expect(hrefs.map((href) => carried(dragLink(href)))).toEqual(paths.map((path) => ({ path, threadId: "thr_1" })));
  const calls = (method: string) => slot.inspection.rpcCalls.filter((call) => call.method === method).map((call) => call.input);
  expect(calls("attachFile")).toEqual(paths.map((path) => ({ path, threadId: "thr_1" })));
  // Pressing a link asks whether it is a folder, for the drag's icon.
  expect(calls("isFolder")).toEqual(calls("attachFile"));

  // A link in a timeline belongs to that timeline's thread, as in a split pane or an embedded chat.
  document.body.insertAdjacentHTML("beforeend", `<div data-timeline-row-id="thr_2:assistant:kind:assistant"><a id="other" href="/tmp/LICENSE">x</a></div>`);
  expect(carried(drag(document.getElementById("other")!))).toEqual({ path: "/tmp/LICENSE", threadId: "thr_2" });
  // The attribute would make the link's text unselectable.
  expect(document.getElementById("other")!.hasAttribute("draggable")).toBe(false);
  slot.lifecycle.unmount();
});

it("drags links and images from side panels using the machine in the URL, even with another thread focused", () => {
  const slot = renderSlot(overlay, {}, { rpc, context: { threadId: "thr_other" } });
  const url = "/api/v1/hosts/host_mac/files/Users/me/July%20%231%25";
  document.body.insertAdjacentHTML(
    "beforeend",
    `<aside>
      <a href="${url}.pdf?download=1"><span id="size">3 KB</span></a>
      <button><img id="preview" src="${url}.png?v=123"></button>
    </aside>`,
  );
  expect(carried(drag(document.getElementById("size")!))).toEqual({ path: "/Users/me/July #1%.pdf", hostId: "host_mac" });
  expect(carried(drag(document.getElementById("preview")!))).toEqual({ path: "/Users/me/July #1%.png", hostId: "host_mac" });
  expect(carried(dragLink("/api/v1/threads/thr_doc/host-files/tmp/report.pdf#L2"))).toEqual({ path: "/tmp/report.pdf", threadId: "thr_doc" });
  expect(carried(dragLink("/api/v1/projects/p1/attachments/content?path=notes.txt"))).toEqual({ path: "notes.txt", projectId: "p1" });
  for (const href of [`https://example.com${url}.pdf`, "/api/v1/hosts/host_mac/files/", "/api/v1/hosts/host_mac/files/bad%ZZ"]) {
    expect(carried(dragLink(href))).toEqual({ "text/uri-list": href });
  }
  expect(slot.inspection.rpcCalls.filter(({ method }) => method === "attachFile")).toHaveLength(4);
  slot.lifecycle.unmount();
});

it("shows the drag as a chip with the file's icon and name", async () => {
  const slot = renderSlot(overlay, {}, { rpc, context: { threadId: "thr_1" } });
  // bb links a path in inline code once it finds the file there; a folder's link has no trailing slash.
  document.body.insertAdjacentHTML(
    "beforeend",
    `<a id="code" data-clipboard-inline-code href="file:///Users/me/%D0%BF%D0%B0%D0%BF%D0%BA%D0%B0">/Users/me/папка</a>
    <a id="file" href="file:///Users/me/%D0%BE%D1%82%D1%87%D1%91%D1%82.pdf">отчёт.pdf</a>`,
  );
  const settled = () => new Promise((resolve) => setTimeout(resolve));
  const onPage = () => document.querySelectorAll("div[style*='-10000px']").length;
  const dragged = [];
  for (const id of ["code", "file"]) {
    fire(document.getElementById(id)!, "pointerdown");
    // The server says whether it is a folder before the mouse moves far enough to start the drag.
    await settled();
    const data = new Map<string, string>();
    fire(document.getElementById(id)!, "dragstart", data);
    dragged.push(carried(data));
  }
  expect(dragged).toEqual([
    { path: "/Users/me/папка", threadId: "thr_1" },
    { path: "/Users/me/отчёт.pdf", threadId: "thr_1" },
  ]);
  expect(chips).toEqual([
    { name: "папка", icon: "Folder", onPage: true, x: 18 },
    { name: "отчёт.pdf", icon: "File", onPage: true, x: 18 },
  ]);
  // Chromium has drawn the chip as the drag started; it leaves the page.
  expect(onPage()).toBe(1);
  await settled();
  expect(onPage()).toBe(0);
  slot.lifecycle.unmount();
});

it("shows the drag of an image as its thumbnail", () => {
  const slot = renderSlot(overlay, {}, { rpc });
  const drawImage = vi.fn();
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
  const sizes = { wide: [1600, 800], tall: [100, 3200], small: [40, 30], loading: [0, 0] };
  for (const [id, [width, height]] of Object.entries(sizes)) {
    document.body.insertAdjacentHTML("beforeend", `<button><img id="${id}" src="/api/v1/threads/thr_1/host-files/tmp/${id}.png"></button>`);
    const image = document.getElementById(id)!;
    Object.defineProperties(image, { naturalWidth: { value: width }, naturalHeight: { value: height } });
    expect(carried(drag(image))).toEqual({ path: `/tmp/${id}.png`, threadId: "thr_1" });
  }
  // It fits the box in its own proportions, and a small image keeps its size.
  expect(thumbnails.map(({ style, onPage }) => [style.width, style.height, onPage])).toEqual([
    ["160px", "80px", true],
    ["5px", "160px", true],
    ["40px", "30px", true],
  ]);
  expect(drawImage.mock.calls.map(([image]) => image.id)).toEqual(["wide", "tall", "small"]);
  // An image that has not loaded has nothing to show yet.
  expect(chips.map((chip) => chip.name)).toEqual(["loading.png"]);
  getContext.mockRestore();
  slot.lifecycle.unmount();
});

it("drags the images bb serves and the file chips of user messages", () => {
  const project = renderSlot(
    { component: () => <>{messageFiles.experimental_useData!({ threadId: "thr_1" }) as string}</> },
    {},
    { threads: { thr_1: { status: "ready", thread: { projectId: "p1" } as never } } },
  );
  expect(project.container.textContent).toBe("p1");
  const page = renderSlot(overlay, {}, { rpc });
  drawMessage("thr_1:user-seed:7", [
    { type: "localImage", path: "image-1.png", name: "image-1.png" },
    { path: "---1-x.xlsx", name: "Отчёт.xlsx" },
    { path: "---2-y.xlsx", name: "Отчёт.xlsx" },
    { path: "---3-z.txt", name: "a · b.txt" },
    { path: "---4-a", name: "a" },
    { path: "/Users/me/host.txt", name: "host.txt" },
    { path: "---5-c.mp4", name: "clip.mp4" },
  ]);
  document.body.insertAdjacentHTML(
    "beforeend",
    `<div data-timeline-row-id="thr_1:user-seed:7">
      <button id="image" aria-label="image-1.png"><img src="/api/v1/projects/p1/attachments/content?path=image-1.png"></button>
      <button id="absolute" aria-label="shot.png"><img src="/api/v1/projects/p1/attachments/content?path=%2FUsers%2Fme%2Fshot.png"></button>
      <button id="video" aria-label="clip.mp4"><video src="/api/v1/projects/p1/attachments/content?path=---5-c.mp4"></video></button>
      <button id="first"><span>Отчёт.xlsx · 635 KB</span></button>
      <button id="second"><span>Отчёт.xlsx · 1 MB</span></button>
      <button id="dotted"><span>a · b.txt · 2 KB</span></button>
      <button id="short"><span>a · 3 KB</span></button>
      <button id="host"><span>host.txt · 1 KB</span></button>
      <button id="copy">Copy</button>
    </div>
    <button id="tile"><img src="/api/v1/threads/thr_1/host-files/Users/me/a%20b.png"></button>
    <button id="foreign"><img src="https://example.com/api/v1/threads/thr_1/host-files/Users/me/x.png"></button>
    <img id="swipe" draggable="false" src="/api/v1/threads/thr_1/host-files/Users/me/c.png">`,
  );
  const dragged = (id: string) => carried(drag(document.getElementById(id)!.firstElementChild ?? document.getElementById(id)!));
  expect(dragged("image")).toEqual({ path: "image-1.png", projectId: "p1" });
  // bb draws an image attached by absolute path through the uploads route; the file is on the thread's machine.
  expect(dragged("absolute")).toEqual({ path: "/Users/me/shot.png", threadId: "thr_1" });
  expect(dragged("video")).toEqual({ path: "---5-c.mp4", name: "clip.mp4", projectId: "p1" });
  // Two files of one name go in their order; a name may hold the chip's separator.
  expect(dragged("first")).toEqual({ path: "---1-x.xlsx", name: "Отчёт.xlsx", projectId: "p1" });
  expect(dragged("second")).toEqual({ path: "---2-y.xlsx", name: "Отчёт.xlsx", projectId: "p1" });
  expect(dragged("dotted")).toEqual({ path: "---3-z.txt", name: "a · b.txt", projectId: "p1" });
  expect(dragged("short")).toEqual({ path: "---4-a", name: "a", projectId: "p1" });
  expect(dragged("host")).toEqual({ path: "/Users/me/host.txt", name: "host.txt", threadId: "thr_1" });
  expect(document.getElementById("first")!.draggable).toBe(true);
  expect(dragged("tile")).toEqual({ path: "/Users/me/a b.png", threadId: "thr_1" });
  for (const id of ["copy", "foreign", "swipe"]) expect(dragged(id)).toEqual({});
  expect(document.getElementById("copy")!.draggable).toBe(false);
  expect(page.inspection.rpcCalls).toHaveLength(9);
  // An upload's chip shows the name bb shows.
  expect(chips.map((chip) => chip.name)).toEqual(["image-1.png", "shot.png", "clip.mp4", "Отчёт.xlsx", "Отчёт.xlsx", "a · b.txt", "a", "host.txt", "a b.png"]);
  page.lifecycle.unmount();
  project.lifecycle.unmount();
});

it("drags the attachments of a composer to other composers", () => {
  const page = renderSlot(overlay, {}, { rpc });
  // bb's layout of a composer: a row of banners, which may hold a queued message's editor, then the box.
  const draw = (id: string, scope: PluginComposerScope, attachments: ComposerAttachment[], queued = "") => {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div data-promptbox-shell><div id="${id}-banners">${queued}</div><div><form data-promptbox id="${id}">
        ${attachments.map(({ name }) => `<button aria-label="${name}"><img src="blob:http://localhost:3000/${name}"></button><button aria-label="Remove ${name}"></button>`).join("")}
      </form></div></div>`,
    );
    const slot = renderSlot(marker, {}, { composer: { scope, attachments } });
    document.getElementById(`${id}-banners`)!.append(slot.container);
    return slot;
  };
  const image = (path: string, sourceProjectId?: string) => ({ type: "localImage", path, name: "image.png", sourceProjectId }) as ComposerAttachment;
  const thread = (threadId: string) => ({ kind: "thread", threadId, projectId: "p1", environmentId: null }) as const;
  // Pasted screenshots all have the same name.
  const queued = `<form data-promptbox id="queued"><button aria-label="image.png"><img src="blob:http://localhost:3000/q"></button></form>`;
  const slots = [
    draw("a", thread("thr_a"), [image("image-1.png"), image("/tmp/image.png"), image("image-2.png", "p2")], queued),
    draw("b", thread("thr_b"), [image("image-3.png")]),
    draw("new", { kind: "new-thread", projectId: null }, [image("image-4.png")]),
    draw("empty", thread("thr_c"), []),
  ];
  const dragged = (form: string) => Array.from(document.querySelectorAll(`#${form} img`)).map((element) => carried(drag(element)));
  expect(dragged("a")).toEqual([
    { path: "image-1.png", name: "image.png", projectId: "p1" },
    { path: "/tmp/image.png", name: "image.png", threadId: "thr_a" },
    { path: "image-2.png", name: "image.png", projectId: "p2" },
  ]);
  expect(dragged("b")).toEqual([{ path: "image-3.png", name: "image.png", projectId: "p1" }]);
  // No project, no upload; and the editor of a queued message is not the thread's composer.
  expect(dragged("new")).toEqual([{}]);
  expect(dragged("queued")).toEqual([{}]);
  expect(slots.map((slot) => slot.container.childElementCount)).toEqual([1, 1, 1, 0]);

  // A drop on the composer the file came from changes nothing; on another one, it attaches the file.
  const fetched = vi.fn(async () => ({ ok: false, json: async () => ({ message: "gone" }) }));
  vi.stubGlobal("fetch", fetched);
  const data = drag(document.querySelector("#b img")!);
  fire(document.getElementById("b")!, "dragover", data);
  expect(plate()).toBeNull();
  fire(document.getElementById("a")!, "dragover", data);
  expect(plate()).toBe("Attach file");
  expect(fire(document.getElementById("b")!, "drop", data).defaultPrevented).toBe(true);
  expect(fetched).not.toHaveBeenCalled();
  drag(document.querySelector("#b img")!);
  fire(document.getElementById("empty")!, "drop", data);
  expect(fetched).toHaveBeenCalledWith("/api/v1/projects/p1/attachments/content?path=image-3.png");
  vi.unstubAllGlobals();
  for (const slot of [page, ...slots]) slot.lifecycle.unmount();
});

it("drops a file on a composer as Finder would, so bb uploads it", async () => {
  const responses: Record<string, { status: number; body: string; type?: string; length?: number }> = {
    "/api/v1/threads/thr_1/host-files/Users/me/%D1%81%D0%BD%D0%B8%D0%BC%D0%BE%D0%BA.png": { status: 200, body: "png", type: "image/png" },
    "/api/v1/projects/p1/attachments/content?path=---1-x.xlsx": { status: 200, body: "sheet", type: "application/xlsx" },
    "/api/v1/hosts/host_mac/files/tmp/a%20%23b.pdf": { status: 200, body: "pdf!", type: "application/pdf" },
    "/api/v1/threads/thr_1/host-files/Users/me/docs": { status: 400, body: "Path is not a regular file" },
    "/api/v1/threads/thr_1/host-files/Users/me/movie.mov": { status: 200, body: "", length: 36_700_161 },
  };
  vi.stubGlobal("fetch", async (url: string) => {
    const { status, body, type, length } = responses[url]!;
    const headers = new Headers({ "content-length": String(length ?? body.length) });
    return { ok: status < 400, headers, json: async () => ({ message: body }), blob: async () => new Blob([body], { type }) };
  });
  vi.stubGlobal(
    "DataTransfer",
    class {
      files: File[] = [];
      items = { add: (file: File) => this.files.push(file) };
      getData = () => "";
    },
  );
  vi.stubGlobal(
    "DragEvent",
    class extends Event {
      dataTransfer: unknown;
      constructor(type: string, init: EventInit & { dataTransfer: unknown }) {
        super(type, init);
        this.dataTransfer = init.dataTransfer;
      }
    },
  );
  // The server can't put the image on the drag: it is on another machine.
  const refusing: typeof rpc = {
    ...rpc,
    attachFile: ({ path }) => {
      if (path.endsWith("снимок.png")) throw new Error("снимок.png is on another machine");
      return null;
    },
  };
  const page = renderSlot(overlay, {}, { rpc: refusing, context: { threadId: "thr_1" } });
  document.body.insertAdjacentHTML(
    "beforeend",
    `<form data-promptbox id="composer"><div id="editor"></div></form>
    <form data-promptbox id="locked"><div id="locked-editor"></div></form>
    <div data-timeline-row-id="thr_1:user-seed:7"><button id="chip"><span>Отчёт.xlsx · 5 B</span></button></div>`,
  );
  drawMessage("thr_1:user-seed:7", [{ path: "---1-x.xlsx", name: "Отчёт.xlsx" }]);
  // bb's composer form takes a drop of files; the locked one takes none.
  const dropped: { name: string; type: string; size: number }[] = [];
  let reached = 0;
  document.getElementById("composer")!.addEventListener("drop", (event) => {
    reached += 1;
    event.preventDefault();
    const { files } = (event as unknown as { dataTransfer: { files?: File[] } }).dataTransfer;
    for (const file of files ?? []) dropped.push({ name: file.name, type: file.type, size: file.size });
  });
  const element = (id: string) => document.getElementById(id)!;
  const dropOn = (target: string, data: Map<string, string>) => fire(element(target), "drop", data).defaultPrevented;

  // A drop that is not ours, such as text, reaches bb.
  expect(dropOn("editor", new Map([["text/plain", "/Users/me/notes.md"]]))).toBe(true);
  expect(reached).toBe(1);

  expect(dropOn("editor", dragLink("file:///Users/me/%D1%81%D0%BD%D0%B8%D0%BC%D0%BE%D0%BA.png"))).toBe(true);
  // The drag ends on the composer: the server's refusal to put the image on it is no news.
  fire(Array.from(document.querySelectorAll("a")).pop()!, "dragend");
  expect(dropOn("editor", drag(element("chip").firstElementChild!))).toBe(true);
  expect(dropOn("editor", dragLink("/api/v1/hosts/host_mac/files/tmp/a%20%23b.pdf?v=2"))).toBe(true);
  await waitFor(() => expect(dropped).toHaveLength(3));
  expect(dropped).toEqual([
    { name: "снимок.png", type: "image/png", size: 3 },
    { name: "Отчёт.xlsx", type: "application/xlsx", size: 5 },
    { name: "a #b.pdf", type: "application/pdf", size: 4 },
  ]);

  dropOn("editor", dragLink("/Users/me/docs"));
  dropOn("editor", dragLink("file:///Users/me/movie.mov"));
  dropOn("locked-editor", dragLink("file:///Users/me/%D1%81%D0%BD%D0%B8%D0%BC%D0%BE%D0%BA.png"));
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(3));
  // The refusal matters only to a drag that ends off a composer.
  dragLink("file:///Users/me/%D1%81%D0%BD%D0%B8%D0%BC%D0%BE%D0%BA.png");
  fire(Array.from(document.querySelectorAll("a")).pop()!, "dragend");
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(4));
  expect(vi.mocked(toast.error).mock.calls.map((call) => call[0]).sort()).toEqual([
    "Could not attach docs: Path is not a regular file",
    "This composer did not take снимок.png",
    "movie.mov exceeds 35 MB",
    "снимок.png is on another machine",
  ]);
  // bb's form saw the text and the three files, never the drags themselves.
  expect(reached).toBe(4);
  page.lifecycle.unmount();
  vi.unstubAllGlobals();
});

it("covers the composer under a drag of files with a plate", async () => {
  const slot = renderSlot(overlay, {}, { rpc });
  document.body.insertAdjacentHTML(
    "beforeend",
    `<form data-promptbox id="composer"><div id="editor"></div></form><form data-promptbox id="other"></form><div id="chat"></div>`,
  );
  const element = (id: string) => document.getElementById(id)!;
  const over = (id: string, data: Map<string, string>) => {
    fire(element(id), "dragover", data);
    return plate();
  };
  const files = (count: number) => new Map([["Files", String(count)]]);

  // The plate comes in once, moves on to the next composer, and leaves with the drag.
  expect(over("editor", files(1))).toBe("Attach file");
  expect(over("composer", files(3))).toBe("Attach 3 files");
  expect(over("other", files(3))).toBe("Attach 3 files");
  expect(animate).toHaveBeenCalledTimes(1);
  expect(over("chat", files(3))).toBeNull();
  over("composer", files(1));
  fire(element("composer"), "dragleave", undefined, { relatedTarget: null });
  expect(plate()).toBeNull();
  over("composer", files(1));
  fire(element("composer"), "drop", files(1));
  expect(plate()).toBeNull();

  // Dragged text is not a file, and a folder does not attach.
  expect(over("composer", new Map([["text/plain", "text"]]))).toBeNull();
  expect(over("composer", dragLink("file:///Users/me/a.md"))).toBe("Attach file");
  const link = document.createElement("a");
  link.href = "/Users/me/папка";
  document.body.append(link);
  fire(link, "pointerdown");
  // The server's answer that it is a folder.
  await new Promise((resolve) => setTimeout(resolve));
  const folder = new Map<string, string>();
  fire(link, "dragstart", folder);
  expect(over("composer", folder)).toBeNull();

  over("composer", files(1));
  slot.lifecycle.unmount();
  expect(plate()).toBeNull();
});

it("lights up the sidebar thread under a drag of files and opens it once the drag rests there", () => {
  vi.useFakeTimers();
  const slot = renderSlot(overlay, {}, { rpc });
  const thread = (id: string) =>
    `<div data-sidebar-rename-row id="row-${id}"><span><a data-sidebar-thread-id="${id}"></a></span><span id="${id}">title</span></div>`;
  document.body.insertAdjacentHTML(
    "beforeend",
    `${thread("thr_a")}${thread("thr_b")}<div data-sidebar-rename-row><span id="section">Section</span>${thread("thr_c")}</div>`,
  );
  const over = (id: string, type = DRAG_FILE_TYPE) => fire(document.getElementById(id)!, "dragover", new Map([[type, ""]]));
  const lit = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-sidebar-rename-row]"))
      .filter((row) => row.style.backgroundColor)
      .map((row) => row.id);

  // Passing over a thread lights it up but does not open it; resting on one does.
  over("thr_a");
  expect(lit()).toEqual(["row-thr_a"]);
  vi.advanceTimersByTime(400);
  over("thr_b", "Files");
  expect(lit()).toEqual(["row-thr_b"]);
  vi.advanceTimersByTime(400);
  expect(slot.inspection.navigateCalls).toEqual([]);
  over("thr_b");
  vi.advanceTimersByTime(200);
  expect(slot.inspection.navigateCalls).toEqual([{ method: "toThread", threadId: "thr_b" }]);

  // A section header is not a thread, though it holds one; dragged text is not a file.
  over("section");
  over("thr_a", "text/plain");
  vi.advanceTimersByTime(1000);
  expect(lit()).toEqual([]);

  // A drag that leaves the window does not open the thread it left.
  over("thr_a");
  fire(document.getElementById("thr_a")!, "dragleave", undefined, { relatedTarget: null });
  vi.advanceTimersByTime(1000);
  expect(lit()).toEqual([]);
  expect(slot.inspection.navigateCalls).toHaveLength(1);
  slot.lifecycle.unmount();
});

it("calls off a drag from another app on Escape until the drag leaves the window", () => {
  vi.useFakeTimers();
  const slot = renderSlot(overlay, {}, { rpc });
  document.body.insertAdjacentHTML(
    "beforeend",
    `<div data-sidebar-rename-row id="row"><a data-sidebar-thread-id="thr_a"></a><span id="title">title</span></div>
    <form data-promptbox id="composer"></form>`,
  );
  const element = (id: string) => document.getElementById(id)!;
  // What reaches bb behind the plugin.
  const reached: string[] = [];
  for (const type of ["keydown", "dragover", "drop"]) document.body.addEventListener(type, () => reached.push(type));
  const files = () => new Map([["Files", ""]]);
  const escape = () => element("composer").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

  // Without a drag over the window, Escape is bb's.
  escape();
  expect(reached).toEqual(["keydown"]);

  fire(element("title"), "dragover", files());
  expect(element("row").style.backgroundColor).not.toBe("");
  reached.length = 0;
  escape();
  expect(element("row").style.backgroundColor).toBe("");
  // macOS keeps reporting the drag: it neither lights up nor opens the thread, and bb does not take it.
  expect(fire(element("title"), "dragover", files()).defaultPrevented).toBe(true);
  expect(fire(element("composer"), "dragover", files()).dataTransfer).toHaveProperty("dropEffect", "none");
  vi.advanceTimersByTime(1000);
  expect(element("row").style.backgroundColor).toBe("");
  expect(slot.inspection.navigateCalls).toEqual([]);
  expect(fire(element("composer"), "drop", files()).defaultPrevented).toBe(true);
  expect(reached).toEqual([]);

  // The next drag works again, after a drop and after leaving the window.
  fire(element("composer"), "dragover", files());
  expect(plate()).toBe("Attach file");
  escape();
  expect(plate()).toBeNull();
  fire(element("composer"), "dragover", files());
  expect(plate()).toBeNull();
  fire(element("composer"), "dragleave", undefined, { relatedTarget: null });
  fire(element("title"), "dragover", files());
  vi.advanceTimersByTime(600);
  expect(slot.inspection.navigateCalls).toEqual([{ method: "toThread", threadId: "thr_a" }]);
  expect(reached).toEqual(["dragover", "dragover"]);
  slot.lifecycle.unmount();
});
