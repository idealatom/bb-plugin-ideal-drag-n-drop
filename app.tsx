import { useEffect, useRef } from "react";
import { toast } from "sonner";
import {
  definePluginApp,
  experimental_Icon as Icon,
  experimental_useThread,
  useBbContext,
  useBbNavigate,
  useComposer,
  useRpc,
  type ComposerAttachment,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import type { DragFile, rpcContract } from "./server";

/** Absolute paths that bb links as they are. No bb route starts like this. */
const BARE_PATH = /^\/(Users|Volumes|Applications|Library|opt|private|tmp|var)\//;

/** bb serves files by host, by thread, or as an upload to a project. */
const HOST_FILE_ROUTE = /^\/api\/v1\/hosts\/([\w-]+)\/files(\/.+)$/;
const THREAD_FILE_ROUTE = /^\/api\/v1\/threads\/([\w-]+)\/host-files(\/.+)$/;
const UPLOAD_ROUTE = /^\/api\/v1\/projects\/([\w-]+)\/attachments\/content$/;

/** The drag's file, for drops inside bb. */
const DRAG_FILE_TYPE = "application/x-bb-ideal-drag-n-drop";

/** How long a drag has to rest on a sidebar thread before bb opens it. */
const SPRING_LOAD_MS = 600;

/** The longer side of the thumbnail a dragged image shows. */
const THUMBNAIL_PX = 160;

/** bb's own limit on an attachment, 35 MB. */
const MAX_ATTACHMENT_BYTES = 36_700_160;

/** Files attached to a message or a draft; relative paths are uploads of `projectId`, absolute ones are on `threadId`'s machine. */
type Attached = { files: readonly ComposerAttachment[]; threadId: string | null; projectId: string | null };

/** The file attachments of the user messages bb has drawn, by message id. */
const messageFiles = new Map<string, Attached>();

/** The composers on screen that hold attachments, by the marker `ComposerMarker` draws in each. */
const composers = new Map<Element, PluginComposerApi>();

const baseName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

/** The thread whose timeline shows `element`: bb's row ids start with it. */
function rowThread(element: Element): string | null {
  return element.closest("[data-timeline-row-id]")?.getAttribute("data-timeline-row-id")?.split(":")[0] ?? null;
}

/** Links and images use the same file URLs. Only unqualified local paths belong to the surrounding thread. */
function fileFromUrl(href: string, threadId: string | null): DragFile | null {
  try {
    const url = new URL(href, window.location.href);
    if (href.startsWith("file:///") || BARE_PATH.test(href)) return { path: decodeURIComponent(url.pathname), threadId };
    if (url.origin !== window.location.origin) return null;
    const host = HOST_FILE_ROUTE.exec(url.pathname);
    if (host) return { path: decodeURIComponent(host[2]!), hostId: host[1]! };
    const thread = THREAD_FILE_ROUTE.exec(url.pathname);
    if (thread) return { path: decodeURIComponent(thread[2]!), threadId: thread[1]! };
    const upload = UPLOAD_ROUTE.exec(url.pathname);
    const path = url.searchParams.get("path");
    if (!upload || !path) return null;
    // bb also uses the uploads route for absolute paths on the thread's machine.
    return path.startsWith("/") ? { path, threadId } : { path, projectId: upload[1]! };
  } catch {
    // Leave malformed links, including invalid percent escapes, to the browser.
    return null;
  }
}

/**
 * The longest of `names` that a chip shows: a file chip reads "name · size", and a name may hold " · " itself.
 * A video chip has no text, only its name as a label.
 */
function chipName(chip: Element, names: readonly string[]) {
  const label = chip.getAttribute("aria-label") ?? chip.textContent?.trim() ?? "";
  return names.filter((name) => label === name || label.startsWith(`${name} · `)).sort((a, b) => b.length - a.length)[0];
}

/** The composer whose box is `form`: bb draws the box right after the row of banners, where the marker is. */
function composerOf(form: HTMLFormElement): PluginComposerApi | undefined {
  for (const [marker, composer] of composers) {
    if (marker.closest("[data-promptbox-shell] > *")?.nextElementSibling?.contains(form)) return composer;
  }
}

/** The box of the composer at `target`, which is where bb takes a drop of files. */
function composerForm(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLFormElement>("form[data-promptbox]") : null;
}

function draftFiles(form: HTMLFormElement): Attached | undefined {
  const composer = composerOf(form);
  if (!composer) return;
  const { scope, draft } = composer;
  return { files: draft.attachments, threadId: "threadId" in scope ? scope.threadId : null, projectId: scope.projectId };
}

/**
 * The file behind a chip or a preview of an attachment, in a user message or a composer. bb stores an upload under a name
 * of its own and draws a new one in a composer from memory, so it goes by the name bb shows.
 */
function attachedFile(chip: HTMLElement): DragFile | null {
  const place = chip.closest("form[data-promptbox], [data-timeline-row-id]");
  if (!place) return null;
  const attached = place instanceof HTMLFormElement ? draftFiles(place) : messageFiles.get(place.getAttribute("data-timeline-row-id")!);
  if (!attached) return null;
  const names = attached.files.map((file) => file.name);
  const name = chipName(chip, names);
  if (name === undefined) return null;
  // bb draws the chips in the order of the files: the k-th chip of a name is the k-th file of that name.
  const peers = Array.from(place.querySelectorAll("button")).filter((button) => chipName(button, names) === name);
  const file = attached.files.filter((file) => file.name === name)[peers.indexOf(chip as HTMLButtonElement)];
  if (file === undefined) return null;
  if (file.path.startsWith("/")) return { path: file.path, name, threadId: attached.threadId };
  const projectId = file.sourceProjectId ?? attached.projectId;
  return projectId === null ? null : { path: file.path, name, projectId };
}

/**
 * The element at `target` that stands for a file, the file, and the image it shows: a link to a local path, an image bb
 * serves from a thread's machine or a project's uploads, or an attachment of a user message or a composer.
 */
function fileSource(
  target: EventTarget | null,
  focusedThread: string | null,
): { element: HTMLElement; file: DragFile; image: HTMLImageElement | null } | null {
  if (!(target instanceof Element)) return null;
  // A path belongs to the machine of the thread whose timeline shows it; outside a timeline, of the thread in focus.
  const threadId = rowThread(target) ?? focusedThread;
  const link = target.closest("a");
  if (link) {
    const file = fileFromUrl(link.getAttribute("href") ?? "", threadId);
    return file === null ? null : { element: link, file, image: null };
  }
  const element = target.closest<HTMLElement>("button") ?? target.closest<HTMLElement>("img");
  if (!element) return null;
  const image = element instanceof HTMLImageElement ? element : element.querySelector("img");
  // Images that opt out of dragging use the gesture for something else, such as swiping through a gallery.
  if (image?.getAttribute("draggable") === "false") return null;
  const file = attachedFile(element) ?? (image && fileFromUrl(image.src, threadId));
  return file === null ? null : { element, file, image };
}

function sidebarThread(target: EventTarget | null): { row: HTMLElement; threadId: string } | null {
  const row = target instanceof Element ? target.closest<HTMLElement>("[data-sidebar-rename-row]") : null;
  const link = row?.querySelector<HTMLElement>("[data-sidebar-thread-id]");
  // Section headers are rename rows too, around thread rows of their own.
  if (!row || !link || link.closest("[data-sidebar-rename-row]") !== row) return null;
  return { row, threadId: link.dataset.sidebarThreadId! };
}

/** The bb route `file`'s bytes come from. */
function fileUrl(file: DragFile) {
  if ("projectId" in file) {
    return `/api/v1/projects/${encodeURIComponent(file.projectId)}/attachments/content?path=${encodeURIComponent(file.path)}`;
  }
  const path = file.path.split("/").map(encodeURIComponent).join("/");
  if ("hostId" in file) return `/api/v1/hosts/${encodeURIComponent(file.hostId)}/files${path}`;
  if (file.threadId === null) throw new Error(`Open the thread with ${baseName(file.path)} to attach it`);
  return `/api/v1/threads/${encodeURIComponent(file.threadId)}/host-files${path}`;
}

/** Drops the dragged file on the composer `form` as Finder would: bb's own drop handling uploads and attaches it. */
async function attach(form: HTMLFormElement, dragged: string) {
  const file = JSON.parse(dragged) as DragFile;
  const name = file.name ?? baseName(file.path);
  const response = await fetch(fileUrl(file));
  if (!response.ok) throw new Error(`Could not attach ${name}: ${((await response.json()) as { message: string }).message}`);
  if (Number(response.headers.get("content-length")) > MAX_ATTACHMENT_BYTES) {
    await response.body?.cancel();
    throw new Error(`${name} exceeds 35 MB`);
  }
  const blob = await response.blob();
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(new File([blob], name, { type: blob.type }));
  const drop = new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer });
  form.dispatchEvent(drop);
  // bb takes the drop only in a composer that takes attachments and is still on screen.
  if (!drop.defaultPrevented) throw new Error(`This composer did not take ${name}`);
}

/**
 * Shows the drag as `element` instead of Chromium's picture of the link or button. Chromium draws the element from the
 * page as the drag starts, so it stays there, off screen, until then.
 */
function showDrag(dataTransfer: DataTransfer, element: HTMLElement) {
  element.style.position = "fixed";
  element.style.top = "0";
  element.style.left = "-10000px";
  document.body.append(element);
  // The mouse holds a chip by its icon, and a thumbnail near its corner.
  dataTransfer.setDragImage(element, 18, Math.min(18, element.offsetHeight / 2));
  setTimeout(() => element.remove());
}

/** A chip with the file's icon and name, in bb's colors and font. */
function fileChip(name: string, icon: Node) {
  const chip = document.createElement("div");
  chip.style.cssText = `display: flex; align-items: center; gap: 6px; max-width: 320px; padding: 4px 10px; border: 1px solid var(--border); border-radius: 9999px;
    background: var(--popover); color: var(--popover-foreground); font: 500 var(--text-sm) / 1.25 var(--font-sans);`;
  const label = document.createElement("span");
  label.style.cssText = "overflow: hidden; text-overflow: ellipsis; white-space: nowrap;";
  label.textContent = name;
  chip.append(icon, label);
  return chip;
}

/** A small copy of a loaded `image`. A canvas has it at once, where a second `img` would load it again. */
function thumbnail(image: HTMLImageElement) {
  const { naturalWidth, naturalHeight } = image;
  const scale = Math.min(1, THUMBNAIL_PX / Math.max(naturalWidth, naturalHeight));
  const width = Math.max(1, Math.round(naturalWidth * scale));
  const height = Math.max(1, Math.round(naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width * window.devicePixelRatio;
  canvas.height = height * window.devicePixelRatio;
  canvas.style.cssText = `box-sizing: content-box; width: ${width}px; height: ${height}px;
    border: 1px solid var(--border); border-radius: 8px;`;
  const context = canvas.getContext("2d")!;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** The plate that covers a composer while a drag of files is over it, as bb covers one under a dragged thread. */
function composerPlate() {
  const plate = document.createElement("div");
  plate.style.cssText = `position: fixed; z-index: 90; pointer-events: none; box-sizing: border-box;
    display: flex; align-items: center; justify-content: center; border-radius: 12px;
    border: 2px solid color-mix(in oklab, var(--primary) 55%, transparent); background: color-mix(in oklab, var(--primary) 12%, transparent);
    color: var(--primary); font: 600 12px var(--font-sans); transition: 90ms ease-out;`;
  return plate;
}

function showError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  toast.error(message, { id: message });
}

/**
 * Drags a file as its path, shown as a thumbnail or a chip; the server swaps that text for the file while the drag is in flight. Dropped
 * on a composer, the file is attached. Covers the composer under a drag of files with a plate that says so. Lights up the
 * sidebar thread under such a drag, and opens it once the drag rests there. Renders only the hidden icons the chips copy.
 */
function DragOverlay() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const focusedThread = useRef<string | null>(null);
  focusedThread.current = useBbContext().threadId;
  const icons = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The file last pressed, and whether the server found it to be a folder.
    let pressed: { path: string; folder: boolean } | null = null;
    // The drag in flight: the server's answer, which matters only if the drop is not on a composer, the composer it
    // started in, and whether it carries a folder.
    let drag: { answer: Promise<unknown>; onComposer: boolean; from: string | undefined; folder: boolean } | null = null;
    let hovered: { row: HTMLElement; timer: ReturnType<typeof setTimeout> } | null = null;
    let plate: HTMLElement | null = null;
    // The drag of files over the window, and whether Escape called it off.
    let over: { canceled: boolean } | null = null;
    const leaveThread = () => {
      if (hovered === null) return;
      clearTimeout(hovered.timer);
      hovered.row.style.backgroundColor = "";
      hovered = null;
    };
    const leaveComposer = () => {
      plate?.remove();
      plate = null;
    };
    const startedIn = (form: HTMLFormElement) => drag?.from !== undefined && drag.from === composerOf(form)?.key;
    const overComposer = (form: HTMLFormElement, items: DataTransferItemList) => {
      const entered = plate === null;
      plate ??= document.body.appendChild(composerPlate());
      // The composer may move or grow under the drag.
      const { left, top, width, height } = form.getBoundingClientRect();
      Object.assign(plate.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
      const count = Array.from(items).filter((item) => item.kind === "file").length;
      plate.textContent = count > 1 ? `Attach ${count} files` : "Attach file";
      if (entered) plate.animate({ opacity: [0, 1], transform: ["scale(1.03)", "none"] }, { duration: 120, easing: "ease-out" });
    };

    // Buttons, such as bb's attachment chips and Image Preview's tiles, drag only once marked draggable.
    // Links drag as they are, and Chromium makes the text of an element with the attribute unselectable.
    const onPointerDown = (event: PointerEvent) => {
      const source = fileSource(event.target, focusedThread.current);
      if (source === null) return;
      if (!source.element.draggable) source.element.draggable = true;
      const press = { path: source.file.path, folder: false };
      pressed = press;
      // Only a link may be a folder. A file the server can't find goes as a file, and the drag reports it.
      if (source.element instanceof HTMLAnchorElement) {
        rpc.call("isFolder", source.file).then(
          (folder) => (press.folder = folder),
          () => {},
        );
      }
    };
    const onDragStart = (event: DragEvent) => {
      const source = fileSource(event.target, focusedThread.current);
      if (source === null || event.dataTransfer === null) return;
      const { file, image } = source;
      event.stopPropagation();
      event.dataTransfer.clearData();
      event.dataTransfer.setData("text/plain", file.path);
      event.dataTransfer.setData(DRAG_FILE_TYPE, JSON.stringify(file));
      event.dataTransfer.effectAllowed = "copy";
      const folder = pressed?.path === file.path && pressed.folder;
      const icon = icons.current!.children[folder ? 1 : 0]!;
      // An image has no size until it loads, and none if it is broken.
      const loaded = image !== null && image.naturalWidth > 0;
      showDrag(event.dataTransfer, loaded ? thumbnail(image) : fileChip(file.name ?? baseName(file.path), icon.cloneNode(true)));
      const answer = rpc.call("attachFile", file).then(
        () => null,
        (error: unknown) => error,
      );
      const form = composerForm(source.element);
      drag = { answer, onComposer: false, from: form ? composerOf(form)?.key : undefined, folder };
    };
    const refuse = (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = "none";
    };
    const onDragOver = (event: DragEvent) => {
      const types = event.dataTransfer?.types ?? [];
      const files = types.includes(DRAG_FILE_TYPE) || types.includes("Files");
      if (files) over ??= { canceled: false };
      if (over?.canceled) return refuse(event);
      const form = composerForm(event.target);
      // bb attaches no folders, and a file is attached already in the composer it came from.
      if (form !== null && files && !drag?.folder && !startedIn(form)) overComposer(form, event.dataTransfer!.items);
      else leaveComposer();
      const thread = sidebarThread(event.target);
      if (thread?.row === hovered?.row) return;
      leaveThread();
      if (thread === null || !files) return;
      // bb's hover color, which a drag does not trigger.
      thread.row.style.backgroundColor = "var(--sidebar-accent)";
      hovered = { row: thread.row, timer: setTimeout(() => navigate.toThread(thread.threadId), SPRING_LOAD_MS) };
    };
    const endOver = () => {
      leaveThread();
      leaveComposer();
      over = null;
    };
    // macOS gives Escape to the app the drag started in, which ends the drag. Once bb becomes the active app mid-drag,
    // Escape comes here instead, and only that other app can end the drag: until it leaves, bb stops reacting to it.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || over === null) return;
      event.preventDefault();
      event.stopPropagation();
      over.canceled = true;
      leaveThread();
      leaveComposer();
    };
    // A null relatedTarget means the drag left the window.
    const onDragLeave = (event: DragEvent) => event.relatedTarget === null && endOver();
    const onDrop = (event: DragEvent) => {
      const canceled = over?.canceled;
      endOver();
      if (canceled) return refuse(event);
      const form = composerForm(event.target);
      const file = event.dataTransfer?.getData(DRAG_FILE_TYPE);
      if (!form || !file) return;
      // The path never reaches bb's editor, which would insert it as text.
      event.preventDefault();
      event.stopPropagation();
      if (drag !== null) drag.onComposer = true;
      // Back in the composer it came from, the file is attached already.
      if (startedIn(form)) return;
      attach(form, file).catch(showError);
    };
    const onDragEnd = () => {
      endOver();
      const ended = drag;
      drag = null;
      if (ended !== null && !ended.onComposer) void ended.answer.then((error) => error !== null && showError(error));
    };

    const listening = new AbortController();
    const options = { capture: true, signal: listening.signal };
    window.addEventListener("pointerdown", onPointerDown, options);
    window.addEventListener("dragstart", onDragStart, options);
    window.addEventListener("keydown", onKeyDown, options);
    window.addEventListener("dragover", onDragOver, options);
    window.addEventListener("dragleave", onDragLeave, options);
    window.addEventListener("drop", onDrop, options);
    window.addEventListener("dragend", onDragEnd, options);
    return () => {
      listening.abort();
      leaveThread();
      leaveComposer();
    };
  }, [rpc, navigate]);
  // bb's icons for the drag's chip, which `fileChip` builds outside React the moment the drag starts.
  return (
    <div ref={icons} hidden>
      <Icon name="File" className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <Icon name="Folder" className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </div>
  );
}

/** Draws nothing: marks where in the page its composer is, once the composer has attachments. */
function ComposerMarker() {
  const composer = useComposer();
  const marker = useRef<HTMLSpanElement>(null);
  const attached = composer.draft.attachments.length > 0;
  useEffect(() => {
    const element = marker.current;
    if (element === null) return;
    composers.set(element, composer);
    return () => void composers.delete(element);
  }, [composer, attached]);
  return attached ? <span ref={marker} hidden /> : null;
}

export default definePluginApp((app) => {
  // The drag pasteboard and the files belong to the Mac that runs the bb server, so remote clients keep bb's behavior.
  if (!["127.0.0.1", "localhost"].includes(window.location.hostname)) return;
  app.slots.experimental_appOverlay({ id: "file-link-drag", component: DragOverlay });
  app.composer.customize({ id: "attachments", banners: [{ id: "marker", chrome: "bare", component: ComposerMarker }] });
  // Shows nothing: the one place bb hands a plugin the files of a message, while drawing it.
  app.slots.messageAction<string | null>({
    id: "message-files",
    title: "Drag files",
    experimental_useData: ({ threadId }) => experimental_useThread(threadId).thread?.projectId ?? null,
    // Meant to be pure; recording the message's files is the exception, and it is idempotent.
    experimental_item: ({ message, data: projectId }) => {
      const files = message.experimental_attachments.filter((file) => file.type === "localFile");
      if (projectId !== null && files.length > 0) messageFiles.set(message.id, { files, threadId: message.threadId, projectId });
      return null;
    },
  });
});
