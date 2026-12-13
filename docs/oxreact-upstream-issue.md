# Draft upstream issue for Oxreact (not filed)

Agustin decides whether and when to file this. Version checked: `@oxreact/cli`
0.6.1, runtime source `packages/@oxreact/dom/src/platform.ts`.

---

**Title:** Paste turns custom clipboard types into File items, so `getData` on them fails and Excalidraw pastes nothing

**What happens**

A page copies with `event.clipboardData.setData(type, string)` under a custom
type, for example `application/vnd.excalidraw.clipboard+json`, plus
`text/plain`. On paste, the `DataTransfer` that Oxreact builds holds the
custom type as a file:

```
[...event.clipboardData.items].map(i => i.kind + ":" + i.type)
// Oxreact 0.6.1: ["file:application/vnd.excalidraw.clipboard+json", "string:text/plain"]
// Chromium:      ["string:application/vnd.excalidraw.clipboard+json", "string:text/plain"]
```

Excalidraw (master, `0.18.0-0d9da45`) walks `clipboardData.items`, sees a
file, takes its image path and pastes nothing. Any page that copies its own
JSON under a custom type and reads it back hits the same thing.

**Repro**

1. Run any app under `--test-control` (its in-memory clipboard keeps every
   type), or any future backend that keeps custom types.
2. In the page:
   ```js
   document.addEventListener("copy", (e) => {
     e.clipboardData.setData("application/x-demo+json", '{"a":1}');
     e.clipboardData.setData("text/plain", "fallback");
     e.preventDefault();
   });
   document.addEventListener("paste", (e) => {
     console.log([...e.clipboardData.items].map((i) => i.kind + ":" + i.type));
     console.log(JSON.stringify(e.clipboardData.getData("application/x-demo+json")));
   });
   ```
3. Ctrl+C, then Ctrl+V.

Expected: `["string:application/x-demo+json", "string:text/plain"]` and `"{\"a\":1}"`.
Actual: `["file:application/x-demo+json", "string:text/plain"]` and `""`.

The system clipboard backend (arboard) keeps only `text/plain`, `text/html`
and `image/png`, so a normal desktop round trip drops the custom type and the
paste falls back to `text/plain`. That hides the bug today. It shows as soon
as the clipboard keeps custom types (test-control does, and so would a
same-process clipboard cache).

**Where**

`packages/@oxreact/dom/src/platform.ts`, `paste()`, the `value:` line of the
`pasteTransfer(entries.map(...))` call:

```ts
value: type.startsWith("text/") ? host.utf8Decode(bytes) :
  new File([bytes], type === "image/png" ? "image.png" : "clipboard", { type }),
```

**Suggested fix (one line)**

Only images become files, as in Chromium; every other type stays a string:

```ts
value: !type.startsWith("image/") ? host.utf8Decode(bytes) :
  new File([bytes], type === "image/png" ? "image.png" : "clipboard", { type }),
```

A stricter version keeps the string/blob distinction from the copy: record
in the clipboard entry whether `setData` (string) or `items.add(file)` wrote
it, and rebuild the same kind on paste.
