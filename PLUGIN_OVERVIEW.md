Agents hand you files as links in their replies. To send one to somebody, you would normally reveal it in Finder and drag it from there. With Ideal Drag-n-Drop you drag the link itself.

## What it does

- Press on a file or folder link in a chat, drag it out of the bb window, and drop it into Telegram, Finder or another app that accepts files.
- Images and files attached to your own messages drag the same way, and so do images that bb or another plugin, such as Ideal Image Preview, shows from a file.
- The other app receives the real file, not its path or a URL. A file attached to a message keeps the name bb shows.
- Drop it on a bb composer instead, and bb attaches it as a file dropped from Finder, an image as an image.
- To attach it in another thread, drag over the sidebar: the thread under the mouse lights up, and when you rest there for a moment bb opens it, and you drop on its composer. This also works for files from Finder.
- Links to web pages and to bb's own pages drag as before.
- If the file no longer exists, bb shows a message with its path.

There is nothing to configure. The only thing it adds on screen is the highlight of the sidebar thread under a drag.

## Requirements

- macOS.
- bb open on the Mac that runs the bb server, in bb Desktop or a browser at `127.0.0.1` or `localhost`. On remote clients the plugin does nothing.

## How it works

bb's window drags the path as text, and the plugin replaces that text with the file on the macOS drag pasteboard, using the system's own `osascript`. It needs no Accessibility permission, account or network access. Between drags it only notes the files of the messages bb draws.
