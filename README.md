# Ideal Drag-n-Drop

A [bb](https://getbb.app) plugin for macOS. Drag a file from a chat straight into Telegram, Finder or any other app, without
opening Finder first. Or drop it on a bb composer to attach it to your next message.

## Install

```sh
bb plugin install https://github.com/idealatom/bb-plugin-ideal-drag-n-drop
```

There is nothing to configure. What drags:

- a link to a local file or folder;
- an image or file attached to your own message;
- an image that bb or another plugin, such as Ideal Image Preview, draws from a file on the thread's machine.

Where it goes:

- **Into another app:** the app receives the real file. A file attached to a message keeps the name bb shows.
- **Onto a bb composer:** bb attaches the file as if you had dropped it from Finder, an image as an image. A folder can't be
  attached.
- **Into another thread:** the sidebar lights up the thread under a drag of files. Rest there for a moment, bb opens the
  thread, and you drop on its composer. This also works for files from Finder.

## Limits

- macOS only.
- bb must be open on the Mac that runs the bb server, at `127.0.0.1` or `localhost`. Remote clients keep bb's usual link drag.
- One file or folder per drag.
- A link or an image from a thread that runs on another machine drags only onto a composer, not into other apps.
  Files uploaded to bb live with the bb server and drag everywhere.
- bb stores an upload under a name of its own, such as `----1797842753363-dg8qqx.xlsx`, and keeps the original name only for
  files. To give the other app that name, the plugin drags a copy with it from a new folder in `$TMPDIR`, which macOS
  clears. On APFS the copy is a clone. An image goes out under its stored name, as bb shows it.

## How it works

1. `app.tsx` finds the file behind the element under the mouse:
   - the `href` of a local link;
   - the `src` of an image on bb's `/api/v1/threads/<id>/host-files/<path>` or project uploads route;
   - for a file chip of a user message, the message's files. bb hands them to a `messageAction` slot that shows nothing.

   bb's attachment chips are buttons, so the plugin marks them draggable on `pointerdown`. On `dragstart` the drag carries
   the file path as text and the file itself under a type of its own, and the plugin calls the `attachFile` RPC method.
2. `server.ts` finds the file on this Mac and runs a short `osascript`. The script waits for the path text on the macOS
   drag pasteboard and replaces it with the file, or with its copy under the original name. This takes about 60 ms.

bb's window owns the drag all the way, but the app under the drop receives a real file.

Inside bb:

3. On a composer, the plugin catches the drop before bb's editor, which would insert the path as text. It fetches the file
   from the same bb routes and drops it on bb's composer form, as Finder would. bb's own upload then attaches it, with its
   progress, size limit and send button.
4. A drag of files over a sidebar thread row paints it with bb's hover color, which a drag does not trigger by itself.
   After 600 ms there it opens the thread through `useBbNavigate().toThread()`.

Simpler routes do not work:

- bb Desktop gives plugins no access to Electron's `startDrag`.
- The browser's `DownloadURL` drag offers only a file promise, which Telegram for macOS does not accept.
- A drag started by a separate process freezes, because macOS keeps sending the mouse to bb's window, where the press began.

## Development

```sh
npm install
npm test
npm run typecheck
bb plugin install .
bb plugin dev
```

## License

[MIT](LICENSE)
