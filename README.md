# Ideal Drag-n-Drop

A [bb](https://getbb.app) plugin for macOS. Drag a file from a chat or side panel straight into Telegram, Finder,
another app or another bb thread.

![A file dragged from one thread into another](screenshots/drag-between-threads.webp)

## Install

```sh
bb plugin install https://github.com/idealatom/bb-plugin-ideal-drag-n-drop
```

Nothing to configure.

## What it does

- Drag a file or folder link, an attachment or an image into any app that takes files. The app gets the real file under
  the name bb shows.
- In side panels, drag a file link or an image just as you would in chat. A direct link to a machine keeps pointing
  to that machine when you switch threads.
- Drop it on a bb composer to attach it. Hold the drag over a thread in the sidebar to open it, then drop on its composer.
  Files from Finder work the same way.
- The composer under the drag lights up and says "Attach file", the way bb does for a dragged thread.
- Drag an image you attached to one composer into another thread the same way.
- While you drag, a thumbnail of the image follows the mouse; for other files, a chip with the file's icon and name.

![Dragging order.json from a side panel onto the thread's composer](screenshots/drag-from-panel.jpg)

## Limits

- macOS only, with bb open on the Mac that runs the bb server: bb Desktop, or a browser at `127.0.0.1` or `localhost`.
- One file or folder per drag.
- Files on another machine attach to bb composers but do not drag into other apps.

## How it works

- `app.tsx` finds the file behind the pressed link, attachment or image, and starts the drag with its path as text.
- `server.ts` swaps that text for the real file on the macOS drag pasteboard with a short `osascript`, about 60 ms later.
  An upload goes as a copy under its original name. No permissions are needed.
- Dropped on a composer, the file goes to bb's own upload, as if it came from Finder.

Plugins can't call Electron's `startDrag`, and the browser's `DownloadURL` drag gives only a file promise, which Telegram
does not accept. Hence the pasteboard swap.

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
