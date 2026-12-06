# Changelog

## Unreleased

### Added

- **Git in the toolbar.** A *Branch* button next to the environment shows the current branch
  and opens the branch list. Clicking a branch switches to it; every branch has a pull and a
  push button with the number of commits waiting; a fetch button looks for what is new on the
  remote. *Choose Repository...* assigns Fer to another repository. Fer runs the local `git`
  program (see the `fer.gitPath` setting) and works with any git server.
  Switching a branch always works: what is waiting is committed on the branch that is left
  (changes to files of the branch, and new requests and environments; never ignored files
  or new files elsewhere). Fer never merges: a pull puts local commits on top of the remote's.

### Changed

- Saving a request or folder scripts that did not change no longer rewrites the file.

### Removed

- **Global and collection variables.** Variables now live in environments only:
  `fer.globals`, `fer.collectionVariables`, `postman.setGlobalVariable(...)` and the
  `_globals.json` / `_variables.json` files are gone. `fer.variables.set(...)` still sets a
  value for one send.
- The **More** menu in the toolbar. Its one remaining action is now a **Clear cookies** button.
- The *How It Works* tab of the folder page.
- The explanatory lines above the editors and the explanatory placeholder texts in the
  body and script editors.
- The `JS` mark next to folders that have scripts.

## 0.5.0

A new look. The colours and the paper style stay; the layout is rebuilt around how the panel
is used.

### Changed

- **Request bar**: method, URL, **Send** and **Save** sit in one row at the top of a request,
  with the request name above it as an editable title. The method is coloured.
- **Tabs** instead of one long page: *Headers*, *Body*, *Pre Script*, *After Script* and
  *Settings*. A tab shows how many headers there are and which parts have text. The editor of
  the open tab fills the pane and scrolls inside itself.
- **Response**: status, time and size are always visible at the top; *Body*, *Headers*,
  *Tests* and *Script Output* are tabs, with counts (failed tests turn the count red). The
  body viewer uses all the room of the pane.
- **Resizable panes**: drag the line between the list, the request and the response
  (double-click to reset). A button in the response moves it below the request or next to
  it. Sizes and the open tabs are remembered.
- **Request list**: folder and chevron icons, tidier rows, and a `...` button on every row
  that opens the same menu as a right-click. Menus have icons and are grouped.
- The folder page follows the same design: run options and **Run Folder** in the bar, the
  two scripts as tabs, and a *How It Works* tab.
- Friendlier empty states, a line that moves while a request is being sent, new icons,
  a switch for *Ignore SSL*, and the panel now uses the full width of the VS Code tab.
- The button that sends a request is called **Send** (it was *Send Request*).

## 0.4.0

### Added

- **Folder Page**: right-click a folder and choose *Folder Page* to open a page for the
  folder. It looks like a request, with a **Folder Pre Script** and a **Folder After Script**
  that run for every request inside the folder (sub-folders included), also when one of
  those requests is sent on its own. Folders with scripts are marked `JS` in the list.
  The scripts are stored in a `_folder.json` file inside the folder.
- **Run Folder**: sends all requests of a folder one after another, in the order of the
  list. The **Run Result** shows every request with its status and tests; a row opens to
  show the test details and script output, and *Open request* shows that request with the
  response it got. A run can be repeated several times, stopped at the first failure, and
  cancelled. *Run Folder* is also in the right-click menu of a folder.
- The empty area below the list offers the same for the whole workspace: scripts for every
  request, and a run of all requests.
- During a run `fer.variables` values travel from request to request,
  `fer.execution.setNextRequest('name')` jumps to another request (or ends the run with
  `null`), and `fer.info.iteration` / `fer.info.iterationCount` tell which pass it is.
- Two new snippets for folder runs, and a real-VS-Code check of the folder page.

## 0.3.5

### Fixed

- In VS Code the text of the URL field was cut off at the bottom (the field was drawn about
  half as tall as it should be). Found with the new real-VS-Code check, which now also
  verifies that no editor cuts off its text.

## 0.3.4

### Fixed

- Scrollbars inside the panel were still black with a dark VS Code theme. VS Code sets the
  scrollbar colours in a way that overrode the earlier fix; they now use Fer's light colours.

### Added

- `npm run test:vscode`: starts a separate, real VS Code with Fer loaded and checks the panel
  in it (loading, undo/redo, copy/paste, Tab, saving, the enlarged editor, text size, and
  that VS Code itself does not zoom).

## 0.3.3

### Added

- **`-` and `+` buttons** next to Close in the enlarged editor, with the current text size
  as a percentage between them (click it to go back to 100%). They do the same as
  `Ctrl` + `-` and `Ctrl` + `+`, and switch off at the smallest and largest size.

## 0.3.2

### Added

- **Text size in the enlarged editor.** `Ctrl` + `+`, `Ctrl` + `-` and `Ctrl` + mouse wheel
  make the text bigger or smaller, `Ctrl+0` goes back to normal. Only the text of the large
  editor changes (nothing else is zoomed), the current size is shown as a percentage that can
  be clicked to reset, and the size goes back to normal when the large editor is closed.
  It also works for the enlarged response and script output.

## 0.3.1

### Added

- **Duplicate Folder** in the right-click menu of a folder. The copy (`name-copy`,
  `name-copy-2`, ...) contains every request and sub-folder, keeps their order and appears
  right after the original. Unsaved edits in an open request are saved first, so the copy
  has them.

### Changed

- A duplicated request now appears right after the original when the folder has a custom order.

## 0.3.0

Scripts were rebuilt around a `fer` object with the same shape as Postman's `pm`.

### Added

- **`fer.test` and `fer.expect`** (Chai), with the results listed in a new **Tests** section
  next to the response. A failed test marks the request red in the tree.
- **`fer.response`** (`code`, `status`, `headers`, `json()`, `text()`, `responseTime`, ...) with
  the response assertions: `fer.response.to.have.status(200)`, `.to.be.ok`,
  `.to.have.header(...)`, `.to.have.jsonBody(path, value)`, `.to.have.jsonSchema(schema)`, ...
- **`fer.request`** to read and change the method, URL, query parameters, headers and body.
- **`fer.sendRequest`**: send other requests from a script, with a callback or `await`,
  in loops or in parallel. Bodies can be raw, urlencoded, form-data or GraphQL.
- **Variable scopes** like Postman: `fer.environment`, `fer.collectionVariables`
  (`.request/_variables.json`), `fer.globals` (`.environments/_globals.json`) and
  `fer.variables` (the narrowest scope wins; `set` lasts for one send). A **More** button
  opens the collection and global variable files.
- **Dynamic variables**: `{{$guid}}`, `{{$timestamp}}`, `{{$randomEmail}}` and over a
  hundred more, usable in requests and in `replaceIn`.
- **Cookies** are remembered between requests and sent back like a browser does
  (`fer.cookies`, `fer.cookies.jar()`, setting `fer.rememberCookies`, More -> Clear cookies).
- **Full JavaScript in scripts**: `async`/`await` at the top level, promises, `setTimeout`,
  `setInterval`. Fer waits for everything a script started.
- **Libraries** through `require`: lodash, moment, crypto-js, chai, ajv, tv4, uuid, xml2js,
  cheerio, csv-parse, plus `xml2Json`, `atob`, `btoa`.
- `fer.execution.skipRequest()`, `fer.info`, and `pm` as another name for `fer`, so scripts
  copied from Postman run unchanged. The old `postman.*` and `tests[...]` styles work too.
- The script editor suggests the members of `fer` (also nested, such as
  `fer.response.to.have.`), and a **Snippets** list inserts ready-made scripts.
- 39 more unit tests and 19 more browser tests for all of the above.

### Changed

- Every script runs in **its own thread**. A loop that never ends, also inside a timer or a
  callback, is stopped after the time limit and reported with what the script logged so far;
  it can no longer freeze VS Code. Cancel also stops a running script.
- The default script time limit is 10 seconds (it now covers the requests a script sends).
- Script errors include the kind of error, for example
  `After script error (line 3): TypeError: Cannot read properties of undefined`.
- Request and environment names can no longer start with `_`; such files are Fer's own.

### Not available

- A collection runner (`fer.execution.setNextRequest`, `fer.iterationData`),
  `fer.visualizer`, `fer.vault` and `fer.require`. They exist and say so instead of failing
  in a confusing way.

## 0.2.0

The text fields were rebuilt. The URL, headers, body and scripts used to be plain text
boxes with a coloured copy painted on top; they are now real code editors.

### Added

- Colours for JavaScript in the scripts (keywords, text, numbers, comments) with the script
  API names highlighted, for URL query parameters, and for JSON in the headers.
- Suggestions while typing: environment variables after `{{` (with their values), the
  members of `env`, `request`, `response`, `assert`, `random` and `console`, and common
  header names and values. `Ctrl+Space` opens the list on demand.
- Live JSON checking for headers and body with plain-language messages and the line
  number; the faulty line is highlighted.
- A table view for headers (name / value rows) next to the JSON view.
- Brackets and quotes are paired; `Enter` keeps the indentation.
- Line numbers and folding in every editor; the response body is a read-only viewer with
  colours and folding.
- New shortcuts: `Shift+Alt+F` (beautify), `Ctrl+/` (comment), `Alt+Up/Down` (move line),
  `Shift+Alt+Down` (duplicate line), `Ctrl+Shift+K` (delete line), `Ctrl+D` (next
  occurrence), `Ctrl+F` (find in the panel).
- `Enter` in the URL sends the request; `Enter` in the Name saves.
- The enlarged editor has the same features, a Beautify button and JSON checking, and
  returns the focus to where you were.
- Script errors include the line number.
- Placeholder text explains what each empty field is for.
- A browser test suite (`npm run test:e2e`, 111 tests) that types into every field.

### Fixed

- `Tab` in the headers and script fields was inserted outside the undo history, so
  `Ctrl+Z` after a Tab did not behave. Tab now indents (also whole selections,
  `Shift+Tab` unindents) and is undone like any other edit.
- Undo and redo work the same way in every field, separately per field, and survive saving.
- Beautifying the headers, and applying text from the enlarged editor to the headers or
  scripts, wiped the undo history of that field; each is now a single undo step.
- Opening and closing the enlarged editor without changing anything no longer moves the
  cursor or touches the field.
- A body such as `{name: "Ada"}` (forgotten quotes) was sent as a GraphQL query.
- Pasting several lines into the URL created an invalid URL; it becomes one line.

## 0.1.0

### Added

- **Cancel**: the Send button turns into Cancel while a request is in flight.
- **Response headers**, HTTP status text, human readable time/size and a **Copy** button for the body.
- **Method badges** and a last-result dot (green / amber / red) in the request tree.
- **+ Request / + Folder** buttons, an empty state for new workspaces, and **Edit / New** environment buttons.
- **Open JSON File** in the request context menu.
- `Ctrl+Enter` sends the request.
- Undefined `{{variables}}` are underlined in red, explained on hover and reported in the script output.
- Script API: `response.json()`, `response.statusText`, `assert.notEqual`, `assert.contains`.
- Settings `fer.openOnStartup` and `fer.scriptTimeoutMs`.
- Requests can be sent when no environment exists.
- Default `User-Agent`, `Accept` and `Content-Length` headers; gzip / deflate / brotli responses are decoded; response charset is respected.
- Request, folder and environment names may contain non-English letters.
- Unit tests, ESLint, a CI workflow and a sample workspace.

### Fixed

- Changes a pre script made to `request` were written back into the saved request (and could wipe its headers).
- Clearing the URL, body or a script and saving restored the old value instead of saving it empty.
- Send did nothing and stayed on "Sending..." for a minute when the workspace had no environment.
- A response that arrived after switching to another request was shown on (and cached for) the wrong request.
- Saving re-created the whole editor, losing the cursor position, focus and scroll position.
- Notifications disappeared immediately because the next refresh cleared them.
- Renaming or moving a request or folder lost its custom position; folder renames lost the order of everything inside.
- A value set by a script kept overriding the environment file even after the file was edited by hand.
- `{{ name }}` (with spaces) was highlighted in the editor but resolved to an empty value when sending.
- One environment file with invalid JSON left the panel stuck on "Loading...".
- Every keystroke in an open request JSON file re-read the entire request tree from disk.
- Closing the panel left its listeners running, which then failed on the disposed panel.
- "Fer: Open" could open any number of panels; there is one panel now.
- Hidden panels lost unsaved edits and responses (the panel now keeps its state while in the background).
- A 301/302/303 redirect replayed the POST body instead of switching to GET; credentials are no longer forwarded to another host on redirect.
- Requests with a body were sent chunked, which some servers reject.
- A JSON body with a syntax error was silently wrapped as a GraphQL query.
- Case-only renames ("users" -> "Users") were refused with "already exists" on Windows and macOS.
- Request paths coming from the panel are validated so nothing outside `.request` can be touched.
- Clicking a request no longer rewrites the previous request's file when nothing changed.
- A body starting with an empty line lost that line when the editor was re-opened.
- JSON syntax colours in the body editor were overridden by CodeMirror's defaults.
- The source of `media/main.js` contained raw NUL / BOM bytes, which made git treat it as a binary file.

### Changed

- Deleting a request or folder moves it to the trash.
- Duplicates are named `name-copy`, `name-copy-2`, ... instead of `name-copy-<timestamp>`.
- A failed after-script assertion marks the request as failed in the tree.
- The panel has a Content Security Policy.
- The extension is disabled in untrusted workspaces (it executes scripts from request files).
- Replaced the deprecated `vscode` npm package; `node_modules`, `out/` and `.vsix` files are no longer committed.

## 0.0.2

- Body editor based on CodeMirror with JSON folding.
- Proxy support and configurable request timeout.

## 0.0.1

- Initial version.
