# Fer

Fer is a VS Code extension for working with HTTP APIs without leaving the editor.
Requests and environments are plain JSON files inside your project, so they can be
reviewed, versioned and shared with git like the rest of your code.

- Build requests (method, URL, headers, body) in a panel with a request tree
- Organise requests in folders; drag and drop to move and reorder them
- Environments with `{{variables}}`, highlighted with their value on hover
- Git in the toolbar: switch branches, pull and push without leaving the panel
- Pre and after scripts with a Postman-compatible API (`fer.test`, `fer.expect`, `fer.sendRequest`, ...)
- Test results next to the response; cookies remembered between requests
- JSON body editor with folding, plus a GraphQL-aware *Beautify*
- Response view with status, time, size, headers and formatted body
- Proxy support, per-request "Ignore SSL", request cancellation

## Getting started

1. Open a folder in VS Code.
2. Run **Fer: Open** from the Command Palette (`Ctrl+Shift+P`).
3. Click the **New request** button above the list, give it a name, fill in the URL and
   press **Send**.

Fer stores everything in two folders at the root of the workspace:

```
.request/            one JSON file per request, folders become folders in the tree
.environments/       one JSON file per environment
```

When a workspace already contains a `.request` folder, the panel opens automatically
(turn that off with the `fer.openOnStartup` setting).

### Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+S` | Save the open request |
| `Ctrl+Enter` | Send the open request (unsaved edits are saved first) |
| `Enter` in the URL | Send the request |
| `Enter` in the Name | Save (and rename) the request |
| `Ctrl+Z` / `Ctrl+Y` or `Ctrl+Shift+Z` | Undo / redo, separately for every field |
| `Tab` / `Shift+Tab` | Indent / unindent (the selected lines, when there is a selection) |
| `Ctrl+Space` | Show suggestions |
| `Shift+Alt+F` | Beautify the headers or body |
| `Ctrl+/` | Comment / uncomment lines in a script |
| `Alt+Up` / `Alt+Down` | Move the line up / down |
| `Shift+Alt+Down` | Duplicate the line |
| `Ctrl+Shift+K` | Delete the line |
| `Ctrl+D` | Select the next occurrence of the selection (multiple cursors) |
| `Ctrl+Q` | Fold / unfold the block under the cursor |
| `Ctrl+F` | Find in the panel |
| `Esc` | Close the suggestion list, then the enlarged editor |
| `Ctrl` + `+` / `Ctrl` + `-` | In the enlarged editor: make the text bigger / smaller |
| `Ctrl` + mouse wheel | In the enlarged editor: make the text bigger / smaller |
| `Ctrl+0` | In the enlarged editor: back to the normal text size |

On macOS use `Cmd` instead of `Ctrl`.

### Editing

A request has its method, URL, **Send** and **Save** in one bar, and tabs below it:
*Headers*, *Body*, *Pre Script*, *After Script* and *Settings*. The response has tabs too:
*Body*, *Headers*, *Tests* and *Script Output*. Drag the lines between the list, the request
and the response to resize them, and use the button at the top right of the response to
put it below the request or next to it.

The URL, headers, body and both scripts are code editors:

- **Colours** for JSON, JavaScript, URL query parameters, `{{variables}}` and the script
  API (`env`, `request`, `response`, `assert`, `random`, `print`, `console`).
- **Brackets and quotes** are closed for you, typed-over when you reach them, and removed
  together. `Enter` between `{` and `}` opens an indented line.
- **Suggestions** appear while you type: environment variables after `{{`, members after
  `env.`, `assert.`, `response.`..., common header names and values in the headers.
  Pick with `Enter` or `Tab`.
- **JSON is checked as you type.** A message under the field says what is wrong and on
  which line ("Line 3: Remove this comma: a comma is not allowed before }"), and the
  line is highlighted. `{{placeholders}}` are allowed with or without quotes.
- **Headers** can be edited as JSON or as a **table** of names and values; switch with the
  *Table / JSON* toggle. Both views edit the same data.
- **Beautify** formats JSON (and GraphQL in the body). It is one undo step.
- The **expand button** in the corner of a field opens it in a large editor with the same
  features. The response body is shown in a read-only viewer with colours and folding.

Right-click the request tree (or use the `...` button of a row) for *New Request*,
*New Folder*, *Duplicate*, *Rename*, *Delete* and *Open JSON File*. Deleted requests and
folders go to the trash.
Right-clicking a folder also offers *Folder Page* and *Run Folder*, see
[Folders: scripts and running a folder](#folders-scripts-and-running-a-folder).

## Requests

A request file looks like this (`.request/users/create-user.json`):

```json
{
  "name": "create-user",
  "request": {
    "method": "POST",
    "url": "{{baseUrl}}/users",
    "headers": {
      "x-api-key": "{{apiKey}}",
      "Content-Type": "application/json"
    },
    "body": "{\n  \"id\": \"{{userId}}\",\n  \"name\": \"Ada\"\n}"
  },
  "scripts": {
    "pre": "env.set('userId', random.uuid());",
    "after": "assert.equal(response.status, 201, 'User was created');"
  },
  "ignoreSsl": false
}
```

- The request **name is its file name**. Renaming a request (in the *Name* field or from
  the tree) renames the file. Letters, digits, `.`, `_` and `-` are kept; anything else
  becomes `-`.
- Supported methods: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`.
- A URL without a scheme (`localhost:3000/users`) is sent as `http://`.
- `ignoreSsl` skips TLS certificate checks for that one request (self-signed certificates).
- A custom order made by dragging is stored in `.request/_order.json`.
- The scripts of a folder are stored in a `_folder.json` file inside that folder.

### GraphQL

Type a GraphQL document directly into the body:

```graphql
query {
  users { id name }
}
```

Fer wraps it into `{ "query": "..." }` and sends it as `application/json`.
*Beautify* formats both JSON and GraphQL.

## Variables

Use `{{name}}` in the URL, headers and body. Hover a variable to see its value.
Variables that are not defined anywhere are underlined in red and are sent as an empty
value (a warning is added to the script output).

Variables live in the active environment (a file in `.environments/`, `fer.environment`
in scripts). A script can also set a value for one send only with `fer.variables.set(...)`;
it wins over the environment and is never saved.

An environment file (`.environments/dev.json`):

```json
{
  "id": "dev",
  "name": "Development",
  "values": {
    "baseUrl": "https://api.dev.example.com",
    "apiKey": "15032004"
  }
}
```

- The environment's id is its file name (`dev.json` -> `dev`).
- Pick the active environment in the toolbar. **Edit** opens its JSON file, **New** creates
  one.
- When a script changes an environment variable, the change **is written to the
  environment file**, so the next request (and your teammates, if you commit the file) see it.

> Variable files often contain secrets. Add `.environments/` to `.gitignore`
> if they must not be committed.

### Dynamic variables

Names starting with `$` produce a new value every time the request is sent, as in Postman:
`{{$guid}}`, `{{$timestamp}}`, `{{$isoTimestamp}}`, `{{$randomInt}}`, `{{$randomEmail}}`,
`{{$randomFirstName}}`, `{{$randomPassword}}`, `{{$randomIP}}`, `{{$randomLoremSentence}}`
and about a hundred more. Type `{{$` to see the list. In scripts:
`fer.variables.replaceIn('{{$randomFirstName}}')`.

### Cookies

Fer remembers the cookies servers set (also on redirects) and sends them back with later
requests to the same site, like a browser. They are kept until the panel is closed;
**Clear cookies** in the toolbar empties the jar and the `fer.rememberCookies` setting turns
this off. A `Cookie` header you write yourself is always sent as it is.

## Git

Request files are plain files, so they live in your git repository. The **Branch** button in
the toolbar, next to the environment, shows the current branch and opens the branch list:

- **Click a branch** to switch to it. The request list then shows the requests of that
  branch. So that a switch always works, Fer first saves what you are editing and
  **commits what is waiting** on the branch you leave, never on the one you switch to. The
  commit is called *Fer: changes on &lt;branch&gt; before switching to &lt;branch&gt;*.
  When what you are editing cannot be saved (a request without a name, say), the switch
  does not happen and Fer shows why.
- **What that commit contains:** every change to a file that is already part of the branch
  (anywhere in the repository), plus new files in Fer's own folders (`.request` and
  `.environments`). **Never:** files that git ignores, and new files anywhere else (notes,
  build output, passwords...) - those stay as they are. A file that one branch ignores is
  not committed on a branch that does not ignore it either: Fer adds it to
  `.git/info/exclude`, the ignore list that belongs to your computer only.
- Every branch has a **pull** and a **push** button. The number on a button is how many
  commits there are to pull or to push. They also work for a branch that is not checked
  out; pushing a branch that is not on the remote yet creates it there.
- **Fer never merges.** When you and the remote both have new commits, a pull puts your
  commits on top of the remote's, so the history stays one line. Changes that are not
  committed are committed first. When your commits and the remote's change the same lines,
  the pull is undone and the branch is left as it was.
- The round arrow at the top **fetches**: it looks on the remote for new branches and
  commits. Branches that only exist on the remote are marked *remote*; clicking one creates
  it on your computer.
- **Choose Repository...** assigns Fer to another repository than the one of the opened
  folder (the choice is remembered for the workspace).

Fer runs the `git` program that is installed on your computer, with the sign-in git already
uses. It works with any git server and does not call a web service of its own.

## Scripts

Each request has two optional JavaScript scripts:

- **Pre script** runs before the request is sent and may change it.
- **After script** runs when the response arrived and is the place for tests.

Scripts use the **`fer`** object, which has the same shape as Postman's `pm` - a script
written for Postman works when you replace `pm.` by `fer.` (and `pm.` itself is accepted
too, so pasted scripts run unchanged).

```js
// after script
fer.test('Status code is 200', () => {
  fer.response.to.have.status(200);
});

fer.test('The user is active', () => {
  const user = fer.response.json();
  fer.expect(user.status).to.equal('active');
  fer.expect(user.roles).to.include('admin');
});

fer.environment.set('userId', fer.response.json().id);
```

The results of `fer.test` are listed on the **Tests** tab of the response; a failed test
marks the request with a red dot in the tree. The **Snippets...** list above each script
editor inserts ready-made pieces, and the editor suggests the members of `fer` as you type.

### Folders: scripts and running a folder

Right-click a folder and choose **Folder Page**. The page looks like a request, but it
belongs to the folder:

- **Folder Pre Script** and **Folder After Script** run for *every* request inside the
  folder, sub-folders included - also when you send one of those requests on its own.
  The order is: outer folder, inner folder, then the request's own script.
- **Run Folder** (or `Ctrl` + `Enter`) sends all requests of the folder one after another,
  in the order of the list. The button turns into **Cancel** while the run is going.
- **Run Result**, where a request shows its response, lists every request of the run with
  its status and its tests. Click a row for the test details and the script output;
  *Open request* shows that request with the response it got in the run.
- *Run it N time(s)* repeats the whole folder; *Stop at the first failure* ends the run at
  the first request that fails (no answer, a 5xx status, a script error or a failed test).

*Run Folder* in the right-click menu opens the page and starts the run right away.
Right-clicking the empty area below the list offers the same for all requests of the
workspace: scripts for every request, and a run of everything.

A typical folder script: every request in the folder gets the token, and none of them may
answer with a server error.

```js
// Folder Pre Script
fer.request.headers.upsert({ key: 'Authorization', value: 'Bearer ' + fer.environment.get('token') });
```

```js
// Folder After Script
fer.test('No server error', () => {
  fer.expect(fer.response.code).to.be.below(500);
});
```

During a run, values set with `fer.variables.set(...)` stay available to the requests that
follow, and scripts can steer the run:

```js
// after script: keep asking until the job is done, then carry on with the next request
if (fer.response.json().state !== 'done') {
  fer.execution.setNextRequest('check-job');   // the name of a request in this folder
}
```

```js
fer.execution.setNextRequest(null);            // end the run after this request
console.log(fer.info.iteration, 'of', fer.info.iterationCount);   // which pass this is
```

### The language

Scripts are ordinary modern JavaScript: loops, functions, classes, `try/catch`,
destructuring, `async`/`await` (also at the top level), promises, `setTimeout` and
`setInterval`. Fer waits for the timers, requests and async tests a script started
before it moves on.

Each script runs in its own thread with a time limit (`fer.scriptTimeoutMs`, 10 seconds
by default). A loop that never ends is stopped and reported; it cannot freeze VS Code.
Errors say which line failed, for example `After script error (line 3): TypeError: ...`.

### Sending requests from a script

```js
// pre script: log in first and use the token
const login = await fer.sendRequest({
  url: '{{baseUrl}}/login',
  method: 'POST',
  header: { 'Content-Type': 'application/json' },
  body: { mode: 'raw', raw: JSON.stringify({ username: 'ada', password: 'secret' }) }
});
fer.environment.set('token', login.json().token);
fer.request.headers.upsert({ key: 'Authorization', value: 'Bearer {{token}}' });
```

`fer.sendRequest(urlOrRequest, callback?)` takes a URL or a request object
(`url`, `method`, `header`, `body` with mode `raw`, `urlencoded`, `formdata` or `graphql`).
It returns a promise and also accepts a `(error, response) => {}` callback. `{{variables}}`
are filled in, and it can be used in loops and with `Promise.all`.

### The `fer` API

| | |
| --- | --- |
| `fer.test(name, fn)` | A named check. `fn` may be async or take a `done` callback. `fer.test.skip(name, fn)` |
| `fer.expect(value)` | [Chai](https://www.chaijs.com/api/bdd/) assertions: `.to.equal`, `.to.eql`, `.to.include`, `.to.have.property`, `.to.be.above`, `.to.match`, ... |
| `fer.response` | `code`, `status`, `headers`, `responseTime`, `responseSize`, `text()`, `json()`, `cookies` |
| `fer.response.to` | `.have.status(200)`, `.be.ok`, `.be.success`, `.be.json`, `.have.header(name, value?)`, `.have.body(textOrRegex?)`, `.have.jsonBody(path?, value?)`, `.have.jsonSchema(schema)`, `.be.notFound`, `.not....` |
| `fer.request` | `method`, `url` (`toString()`, `query`, `addQueryParams`, `getHost()`, ...), `headers` (`get`, `add`, `upsert`, `remove`, `each`), `body` (`raw`, `update(...)`) |
| `fer.environment` | `get`, `set`, `has`, `unset`, `clear`, `toObject`, `replaceIn` |
| `fer.variables` | `get` (a value set for this send, else the environment), `set` (this send only), `has`, `replaceIn`, `toObject` |
| `fer.sendRequest(request, callback?)` | Send another request |
| `fer.cookies` | `get`, `has`, `toObject`, and `jar()` with `get`, `set`, `unset`, `clear`, `getAll` |
| `fer.info` | `eventName` (`prerequest` / `test`), `requestName`, `requestId` |
| `fer.execution.skipRequest()` | Pre script: do not send the request |
| `console.log / info / warn / error`, `print` | Write to *Script Output* |

Libraries, loaded with `require(...)` as in Postman: `lodash`, `moment`, `crypto-js`,
`chai`, `ajv`, `tv4`, `uuid`, `xml2js`, `cheerio`, `csv-parse/sync`, plus Node's `url`,
`util`, `path`, `querystring`, `buffer`, `events`, `assert`. Also available: `xml2Json(text)`,
`atob`, `btoa`, `Buffer`, `URL`.

Older Postman styles keep working as well: `postman.setEnvironmentVariable(...)`,
`tests['name'] = condition`, `responseBody`, `responseCode.code`. So do Fer's own short
helpers from earlier versions: `env.get/set/delete`, `request`, `response`,
`assert.equal(...)`, `random.uuid()`.

Not available, because Fer has no data files for runs and no cloud account:
`fer.iterationData` (it is always empty), `fer.visualizer`, `fer.vault` and `fer.require`
(Postman's package library). `fer.execution.setNextRequest` works while a
[folder is run](#folders-scripts-and-running-a-folder).

### More examples

Change the body before it is sent:

```js
const body = JSON.parse(fer.request.body.raw);
body.email = fer.variables.replaceIn('{{$randomEmail}}');
fer.request.body.update(body);
```

Sign a request:

```js
const CryptoJS = require('crypto-js');
const signature = CryptoJS.HmacSHA256(fer.request.body.raw, fer.environment.get('secret')).toString();
fer.request.headers.upsert({ key: 'X-Signature', value: signature });
```

Check every item of a list, and follow up with another request per item:

```js
const items = fer.response.json().items;

fer.test('Every item has an id', () => {
  for (const item of items) {
    fer.expect(item).to.have.property('id');
  }
});

for (const item of items.slice(0, 3)) {
  const details = await fer.sendRequest(`{{baseUrl}}/items/${item.id}`);
  fer.test(`Item ${item.id} can be loaded`, () => {
    fer.expect(details).to.have.status(200);
  });
}
```

Validate the shape of a response:

```js
fer.test('Body matches the schema', () => {
  fer.response.to.have.jsonSchema({
    type: 'object',
    required: ['id', 'name'],
    properties: { id: { type: 'number' }, name: { type: 'string' } }
  });
});
```

### Every function, with an example

Each block says where it belongs: the **pre script** (before the request is sent) or the
**after script** (when the response arrived). Where it says *any script*, it works in both.

#### Tests - `fer.test`

```js
// after script
// A named check. It is listed under "Tests" as PASS or FAIL.
fer.test('Status code is 200', () => {
  fer.response.to.have.status(200);
});

// One test can hold several checks; it fails at the first one that is wrong.
fer.test('The user looks right', () => {
  const user = fer.response.json();
  fer.expect(user.name).to.equal('Ada');
  fer.expect(user.status).to.equal('active');
});

// A test can be async...
fer.test('A follow-up request works', async () => {
  const res = await fer.sendRequest('{{baseUrl}}/status');
  fer.expect(res.code).to.equal(200);
});

// ...or signal that it is finished by calling done().
fer.test('Finishes a little later', done => {
  setTimeout(() => {
    fer.expect(1 + 1).to.equal(2);
    done();
  }, 100);
});

// Skip a test without deleting it. It is listed as SKIP.
fer.test.skip('Not ready yet', () => {
  fer.expect(true).to.equal(false);
});

// How many tests ran so far.
console.log('tests so far:', fer.test.index());
```

#### Assertions - `fer.expect`

```js
// after script
const data = fer.response.json();

fer.test('Assertions you will use most', () => {
  // equality
  fer.expect(data.id).to.equal(7);                          // same value and type
  fer.expect(data.user).to.eql({ name: 'Ada', roles: ['admin'] }); // same content
  fer.expect(data.id).to.not.equal(8);

  // types
  fer.expect(data.name).to.be.a('string');
  fer.expect(data.id).to.be.a('number');
  fer.expect(data.items).to.be.an('array');
  fer.expect(data.user).to.be.an('object');

  // true, false, missing
  fer.expect(data.active).to.be.true;
  fer.expect(data.deleted).to.be.false;
  fer.expect(data.nickname).to.be.null;
  fer.expect(data.nothing).to.be.undefined;
  fer.expect(data.name).to.exist;
  fer.expect(data.name).to.be.ok;                           // not empty, not 0, not null

  // numbers
  fer.expect(data.total).to.be.above(1);
  fer.expect(data.total).to.be.below(100);
  fer.expect(data.total).to.be.at.least(2);
  fer.expect(data.total).to.be.at.most(2);
  fer.expect(data.total).to.be.within(1, 10);
  fer.expect(data.price).to.be.closeTo(9.99, 0.01);

  // text
  fer.expect(data.name).to.include('Ad');
  fer.expect(data.name).to.match(/^A/);
  fer.expect(data.name).to.have.lengthOf(3);
  fer.expect(data.email).to.not.be.empty;

  // lists
  fer.expect(data.items).to.have.lengthOf(2);
  fer.expect(data.user.roles).to.include('admin');
  fer.expect(data.user.roles).to.have.members(['admin']);
  fer.expect(data.status).to.be.oneOf(['active', 'pending']);
  fer.expect(data.items).to.not.be.empty;

  // objects
  fer.expect(data).to.have.property('id');
  fer.expect(data).to.have.property('name', 'Ada');
  fer.expect(data).to.have.nested.property('user.roles[0]', 'admin');
  fer.expect(data).to.include.keys('id', 'name');
  fer.expect(data.user).to.have.all.keys('name', 'roles');

  // functions that should throw
  fer.expect(() => JSON.parse('{oops')).to.throw();

  // your own message, shown when the check fails
  fer.expect(data.id, 'the id of the user').to.equal(7);
});

// Fail on purpose.
fer.test.skip('Always fails', () => {
  fer.expect.fail('this should never happen');
});
```

#### The response - `fer.response`

```js
// after script
console.log(fer.response.code);            // 200
console.log(fer.response.status);          // "OK"
console.log(fer.response.reason());        // "OK"
console.log(fer.response.responseTime);    // milliseconds
console.log(fer.response.responseSize);    // bytes of the body
console.log(fer.response.size());          // { body, header, total }

const text = fer.response.text();          // the body as text
const data = fer.response.json();          // the body parsed as JSON
console.log(text.length, data.name);

// headers (names are not case sensitive)
console.log(fer.response.headers.get('Content-Type'));
console.log(fer.response.headers.has('X-Request-Id'));
console.log(fer.response.headers.count());
console.log(fer.response.headers.toObject());
console.log(fer.response.headers.all());   // [{ key, value }, ...]
fer.response.headers.each(header => {
  console.log(header.key, '=', header.value);
});

// cookies this response set
console.log(fer.response.cookies.get('session'));
console.log(fer.response.cookies.has('session'));
console.log(fer.response.cookies.toObject());
```

#### Response checks - `fer.response.to`

```js
// after script
fer.test('Checks on the response', () => {
  // status
  fer.response.to.have.status(200);            // by code
  fer.response.to.have.status('OK');           // by text
  fer.response.to.be.ok;                       // exactly 200
  fer.response.to.be.success;                  // any 2XX
  fer.response.to.not.be.error;                // not 4XX or 5XX
  fer.response.to.not.be.clientError;          // not 4XX
  fer.response.to.not.be.serverError;          // not 5XX
  fer.response.to.not.be.redirection;          // not 3XX
  fer.response.to.not.be.notFound;             // not 404
  fer.response.to.not.be.unauthorized;         // not 401
  fer.response.to.not.be.forbidden;            // not 403
  fer.response.to.not.be.badRequest;           // not 400
  fer.response.to.not.be.rateLimited;          // not 429
  fer.response.to.not.be.accepted;             // not 202

  // headers
  fer.response.to.have.header('Content-Type');
  fer.response.to.have.header('Content-Type', 'application/json');
  fer.response.to.not.have.header('X-Debug');

  // body
  fer.response.to.be.withBody;                 // there is a body
  fer.response.to.be.json;                     // the body is JSON
  fer.response.to.have.body();                 // there is a body
  fer.response.to.have.body(/"name":"Ada"/);   // the text matches
  fer.response.to.have.jsonBody();             // the body is JSON
  fer.response.to.have.jsonBody('user.name');  // this path exists
  fer.response.to.have.jsonBody('user.roles[0]', 'admin'); // value at a path
  fer.response.to.not.have.jsonBody('user.password');

  // shape of the JSON
  fer.response.to.have.jsonSchema({
    type: 'object',
    required: ['id', 'name'],
    properties: {
      id: { type: 'number' },
      name: { type: 'string' },
      items: { type: 'array', items: { type: 'object', required: ['id'] } }
    }
  });

  // speed
  fer.response.to.have.responseTime.below(2000);
  fer.expect(fer.response.responseTime).to.be.below(2000);
});
```

#### The request - `fer.request`

```js
// pre script
// read
console.log(fer.request.name);                     // name of the request
console.log(fer.request.method);                   // "POST"
console.log(fer.request.url.toString());           // the URL as typed, with {{variables}}
console.log(fer.request.url.getHost());            // "{{baseUrl}}" or "api.example.com"
console.log(fer.request.url.getPath());            // "/users"
console.log(fer.request.url.getQueryString());     // "page=1&size=20"
console.log(fer.request.url.query.get('page'));    // "1"
console.log(fer.request.headers.get('Content-Type'));
console.log(fer.request.body.raw);                 // the body text

// change the method and the URL
fer.request.method = 'PUT';
fer.request.url = '{{baseUrl}}/users/42?page=1';
fer.request.url.update('{{baseUrl}}/users/42?page=1');

// query parameters
fer.request.url.query.add({ key: 'sort', value: 'name' });
fer.request.url.query.upsert({ key: 'page', value: '2' });   // add or replace
fer.request.url.query.remove('sort');
fer.request.url.addQueryParams({ size: 50, order: 'asc' });
fer.request.url.addQueryParams('a=1&b=2');
fer.request.url.removeQueryParams(['a', 'b']);
console.log(fer.request.url.query.has('size'), fer.request.url.query.all());

// headers
fer.request.headers.add({ key: 'X-Trace', value: 'abc' });
fer.request.headers.upsert({ key: 'Authorization', value: 'Bearer {{token}}' });
fer.request.headers.remove('X-Trace');
console.log(fer.request.headers.has('Authorization'), fer.request.headers.toObject());
fer.request.headers.each(header => console.log(header.key, header.value));

// body
fer.request.body.update('plain text body');
fer.request.body.update({ name: 'Ada', roles: ['admin'] });   // sent as JSON
fer.request.body.raw = JSON.stringify({ name: 'Grace' });
```

#### Variables - `fer.environment`, `fer.variables`

```js
// any script
// The active environment. Changes are saved to its file.
fer.environment.set('token', 'abc123');
fer.environment.set('retries', 3);                  // numbers are fine too
fer.environment.set('lastUser', { id: 7, name: 'Ada' }); // saved as JSON text
console.log(fer.environment.get('token'));
console.log(fer.environment.has('token'));
console.log(fer.environment.name);                  // "dev"
console.log(fer.environment.toObject());            // every variable
console.log(fer.environment.replaceIn('{{baseUrl}}/users/{{retries}}'));
fer.environment.unset('retries');
// fer.environment.clear();                         // removes every variable

// fer.variables reads a value set for this send first, then the environment.
console.log(fer.variables.get('baseUrl'));
console.log(fer.variables.has('baseUrl'));
console.log(fer.variables.toObject());
console.log(fer.variables.replaceIn('{{baseUrl}}/users/{{token}}'));

// fer.variables.set() is for this send only: it is not written to any file,
// but the request and the after script can use it.
fer.variables.set('requestId', 'r-' + Date.now());
fer.variables.unset('requestId');
```

#### Dynamic variables - `{{$...}}`

Use them directly in the URL, the headers or the body:

```json
{
  "id": "{{$guid}}",
  "createdAt": "{{$isoTimestamp}}",
  "name": "{{$randomFullName}}",
  "email": "{{$randomEmail}}",
  "age": {{$randomInt}},
  "city": "{{$randomCity}}",
  "note": "{{$randomLoremSentence}}"
}
```

Or in a script:

```js
// any script
console.log(fer.variables.replaceIn('{{$guid}}'));              // 0b6f1a2e-...
console.log(fer.variables.replaceIn('{{$timestamp}}'));         // 1764770000
console.log(fer.variables.replaceIn('{{$isoTimestamp}}'));      // 2026-12-03T14:00:00.000Z
console.log(fer.variables.replaceIn('{{$randomInt}}'));         // 0 - 1000
console.log(fer.variables.replaceIn('{{$randomBoolean}}'));
console.log(fer.variables.replaceIn('{{$randomFirstName}} {{$randomLastName}}'));
console.log(fer.variables.replaceIn('{{$randomEmail}}'));
console.log(fer.variables.replaceIn('{{$randomUserName}}'));
console.log(fer.variables.replaceIn('{{$randomPassword}}'));
console.log(fer.variables.replaceIn('{{$randomPhoneNumber}}'));
console.log(fer.variables.replaceIn('{{$randomCity}}, {{$randomCountry}}'));
console.log(fer.variables.replaceIn('{{$randomStreetAddress}}'));
console.log(fer.variables.replaceIn('{{$randomCompanyName}}'));
console.log(fer.variables.replaceIn('{{$randomJobTitle}}'));
console.log(fer.variables.replaceIn('{{$randomUrl}}'));
console.log(fer.variables.replaceIn('{{$randomIP}}'));
console.log(fer.variables.replaceIn('{{$randomColor}} {{$randomHexColor}}'));
console.log(fer.variables.replaceIn('{{$randomPrice}} {{$randomCurrencyCode}}'));
console.log(fer.variables.replaceIn('{{$randomProductName}}'));
console.log(fer.variables.replaceIn('{{$randomWeekday}} {{$randomMonth}}'));
console.log(fer.variables.replaceIn('{{$randomDateFuture}}'));
console.log(fer.variables.replaceIn('{{$randomFileName}}'));
console.log(fer.variables.replaceIn('{{$randomLoremSentence}}'));

// Keep a generated value so the after script can check it.
fer.variables.set('newEmail', fer.variables.replaceIn('{{$randomEmail}}'));
```

#### Sending requests - `fer.sendRequest`

```js
// any script
// The shortest form: a URL and a callback.
fer.sendRequest('{{baseUrl}}/status', (error, res) => {
  if (error) {
    console.error('could not connect:', error.message);
    return;
  }
  console.log(res.code, res.status, res.json());
});

// With await. Nothing else runs until the answer is here.
const res = await fer.sendRequest('{{baseUrl}}/users');
console.log(res.code, res.responseTime, res.headers.get('Content-Type'));

// A full request: method, headers and a JSON body.
const created = await fer.sendRequest({
  url: '{{baseUrl}}/users',
  method: 'POST',
  header: {
    'Content-Type': 'application/json',
    Authorization: 'Bearer {{token}}'
  },
  body: {
    mode: 'raw',
    raw: JSON.stringify({ name: 'Ada', email: '{{$randomEmail}}' })
  }
});
console.log(created.json());

// Headers can also be a list.
await fer.sendRequest({
  url: '{{baseUrl}}/users',
  header: [
    { key: 'Accept', value: 'application/json' },
    { key: 'X-Api-Key', value: '{{apiKey}}' }
  ]
});

// A form (application/x-www-form-urlencoded).
await fer.sendRequest({
  url: '{{baseUrl}}/login',
  method: 'POST',
  body: {
    mode: 'urlencoded',
    urlencoded: [
      { key: 'username', value: '{{username}}' },
      { key: 'password', value: '{{password}}' }
    ]
  }
});

// Form data (multipart/form-data, text fields).
await fer.sendRequest({
  url: '{{baseUrl}}/upload',
  method: 'POST',
  body: {
    mode: 'formdata',
    formdata: [
      { key: 'title', value: 'My file' },
      { key: 'description', value: 'Sent from a script' }
    ]
  }
});

// GraphQL.
await fer.sendRequest({
  url: '{{baseUrl}}/graphql',
  method: 'POST',
  body: {
    mode: 'graphql',
    graphql: {
      query: 'query ($id: ID!) { user(id: $id) { name } }',
      variables: { id: 7 }
    }
  }
});

// The answer has the same members as fer.response, and can be tested.
fer.test('The follow-up request succeeded', () => {
  fer.expect(res).to.have.status(200);
  res.to.have.header('Content-Type');
});

// Handle a failure yourself.
try {
  await fer.sendRequest('http://localhost:1/not-running');
} catch (error) {
  console.warn('the request failed:', error.message);
}
```

Requests in a loop, one after another or all at once:

```js
// after script
const ids = [1, 2, 3];

// one after another
for (const id of ids) {
  const item = await fer.sendRequest(`{{baseUrl}}/items/${id}`);
  console.log(id, item.code);
}

// all at the same time
const answers = await Promise.all(ids.map(id => fer.sendRequest(`{{baseUrl}}/items/${id}`)));
fer.test('All items can be loaded', () => {
  for (const answer of answers) {
    fer.expect(answer.code).to.equal(200);
  }
});

// keep asking until something is ready (at most 5 times)
let attempts = 0;
let ready = false;
while (!ready && attempts < 5) {
  const check = await fer.sendRequest('{{baseUrl}}/status');
  ready = check.code === 200;
  attempts++;
  if (!ready) {
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}
console.log('ready after', attempts, 'attempt(s)');
```

Log in before the request and use the token:

```js
// pre script
const login = await fer.sendRequest({
  url: '{{baseUrl}}/login',
  method: 'POST',
  header: { 'Content-Type': 'application/json' },
  body: { mode: 'raw', raw: JSON.stringify({ username: '{{username}}', password: '{{password}}' }) }
});

if (login.code !== 200) {
  throw new Error('Login failed with status ' + login.code);
}

fer.environment.set('token', login.json().token);
fer.request.headers.upsert({ key: 'Authorization', value: 'Bearer {{token}}' });
```

#### Cookies - `fer.cookies`

```js
// any script
// Cookies that are sent with this request.
console.log(fer.cookies.get('session'));
console.log(fer.cookies.has('session'));
console.log(fer.cookies.toObject());

// The cookie jar: read and change the cookies Fer remembers for a site.
const jar = fer.cookies.jar();

await jar.set('{{baseUrl}}', 'language', 'en');
await jar.set('{{baseUrl}}', { name: 'theme', value: 'dark', path: '/' });

console.log(await jar.get('{{baseUrl}}', 'language'));      // "en"
console.log(await jar.getAll('{{baseUrl}}'));               // every cookie for the site

await jar.unset('{{baseUrl}}', 'theme');                    // remove one
// await jar.clear('{{baseUrl}}');                          // remove all for the site

// The same with callbacks, as in Postman.
jar.get('{{baseUrl}}', 'language', (error, value) => {
  console.log('language cookie:', value);
});
```

#### About this run - `fer.info` and `fer.execution`

```js
// any script
console.log(fer.info.eventName);     // "prerequest" in the pre script, "test" in the after script
console.log(fer.info.requestName);   // "create-user"
console.log(fer.info.requestId);     // ".request/users/create-user.json"
```

```js
// pre script
// Do not send the request at all. The script stops here.
if (!fer.environment.has('baseUrl')) {
  fer.execution.skipRequest();
}
```

```js
// any script, while a folder is run (Folder Page > Run Folder)
console.log(fer.info.iteration);        // 0 in the first pass, 1 in the second...
console.log(fer.info.iterationCount);   // how many passes were asked for

fer.execution.setNextRequest('login');  // continue with the request named "login"
fer.execution.setNextRequest(null);     // or: end the run after this request
```

#### Loops, conditions, functions and waiting

```js
// any script
// for
let sum = 0;
for (let i = 1; i <= 10; i++) {
  sum += i;
}

// for...of, over a list
const names = [];
for (const user of [{ name: 'Ada' }, { name: 'Linus' }]) {
  names.push(user.name);
}

// for...in, over the keys of an object
for (const key in { id: 1, name: 'Ada' }) {
  console.log('key:', key);
}

// while, with break and continue
let count = 0;
while (true) {
  count++;
  if (count % 2 === 0) continue;
  if (count > 7) break;
}

// list helpers
const numbers = [5, 3, 8, 1];
console.log(numbers.filter(n => n > 2).map(n => n * 2).sort((a, b) => a - b));
console.log(numbers.reduce((total, n) => total + n, 0), numbers.includes(8), numbers.find(n => n > 5));

// functions
function fullName(user) {
  return `${user.first} ${user.last}`;
}
const shout = text => text.toUpperCase() + '!';
console.log(shout(fullName({ first: 'Ada', last: 'Lovelace' })));

// conditions and errors
try {
  const parsed = JSON.parse('{"ok": true}');
  if (parsed.ok && sum > 50) {
    console.log('all good', sum, names.join(', '), count);
  } else {
    console.warn('something is off');
  }
} catch (error) {
  console.error('not JSON:', error.message);
}

// waiting
await new Promise(resolve => setTimeout(resolve, 200));        // pause 200 ms

setTimeout(() => console.log('runs a little later'), 100);     // Fer waits for it

let ticks = 0;
const timer = setInterval(() => {
  ticks++;
  if (ticks === 3) {
    clearInterval(timer);                                      // always stop an interval
    console.log('ticked 3 times');
  }
}, 50);
```

#### Writing to Script Output

```js
// any script
console.log('plain text', 42, true, { id: 7 }, [1, 2, 3]);
console.info('same as log');
console.warn('shown as a warning');
console.error('shown as an error');
print('print works like console.log');
```

#### Libraries - `require`

```js
// any script
// lodash: working with lists and objects
const _ = require('lodash');
const users = [{ name: 'Ada', age: 36, team: 'a' }, { name: 'Linus', age: 28, team: 'b' }];
console.log(_.map(users, 'name'), _.sortBy(users, 'age')[0].name, _.groupBy(users, 'team'));
console.log(_.get({ a: { b: [{ c: 1 }] } }, 'a.b[0].c'), _.uniq([1, 1, 2]), _.sum([1, 2, 3]), _.chunk([1, 2, 3, 4], 2));

// moment: dates and times
const moment = require('moment');
console.log(moment().format('YYYY-MM-DD HH:mm:ss'));
console.log(moment().add(7, 'days').toISOString());
console.log(moment('2024-01-31').isBefore('2024-02-01'), moment().diff(moment('2024-01-01'), 'days'));

// crypto-js: hashes, signatures and encoding
const CryptoJS = require('crypto-js');
console.log(CryptoJS.MD5('text').toString());
console.log(CryptoJS.SHA256('text').toString());
console.log(CryptoJS.HmacSHA256('message', 'secret').toString());
console.log(CryptoJS.enc.Base64.stringify(CryptoJS.enc.Utf8.parse('user:password')));
const encrypted = CryptoJS.AES.encrypt('secret text', 'passphrase').toString();
console.log(CryptoJS.AES.decrypt(encrypted, 'passphrase').toString(CryptoJS.enc.Utf8));

// uuid
const { v4: uuidv4 } = require('uuid');
console.log(uuidv4());

// ajv and tv4: check data against a JSON schema
const Ajv = require('ajv');
const ajv = new Ajv();
const schema = { type: 'object', required: ['id'], properties: { id: { type: 'number' } } };
console.log(ajv.validate(schema, { id: 7 }), ajv.validate(schema, { id: 'seven' }), ajv.errorsText());

const tv4 = require('tv4');
console.log(tv4.validate({ id: 7 }, schema));

// xml2js: read XML
const xml2js = require('xml2js');
xml2js.parseString('<user id="7"><name>Ada</name></user>', (error, result) => {
  console.log(result.user.name[0], result.user.$.id);
});

// cheerio: read HTML like jQuery
const cheerio = require('cheerio');
const $ = cheerio.load('<ul><li class="first">one</li><li>two</li></ul>');
console.log($('li').length, $('li.first').text());

// csv-parse: read CSV
const { parse } = require('csv-parse/sync');
console.log(parse('name,age\nAda,36\nLinus,28', { columns: true }));

// chai (the same library fer.expect uses)
const { expect } = require('chai');
expect([1, 2, 3]).to.have.lengthOf(3);
```

#### Small helpers

```js
// any script
// XML to an object in one call
console.log(xml2Json('<order><id>5</id><status>paid</status></order>'));  // { order: { id: '5', status: 'paid' } }

// Base64
console.log(btoa('user:password'));        // text -> Base64
console.log(atob('dXNlcjpwYXNzd29yZA==')); // Base64 -> text
console.log(Buffer.from('hello').toString('base64'), Buffer.from('aGVsbG8=', 'base64').toString());

// URLs
const url = new URL('https://api.example.com/users?page=2');
console.log(url.hostname, url.pathname, url.searchParams.get('page'));
console.log(new URLSearchParams({ a: 1, b: 'two' }).toString());
console.log(encodeURIComponent('a b&c'), decodeURIComponent('a%20b'));

// JSON
console.log(JSON.stringify({ a: 1 }, null, 2), JSON.parse('{"a": 1}').a);
```

Basic authentication built by hand:

```js
// pre script
const credentials = btoa(fer.environment.get('username') + ':' + fer.environment.get('password'));
fer.request.headers.upsert({ key: 'Authorization', value: 'Basic ' + credentials });
```

#### Scripts copied from Postman

`pm` is another name for `fer`, so this runs as it is:

```js
// after script
pm.test('Status code is 200', function () {
  pm.response.to.have.status(200);
});

pm.test('Body has the user', function () {
  var jsonData = pm.response.json();
  pm.expect(jsonData.name).to.eql('Ada');
});

pm.environment.set('userId', pm.response.json().id);
```

The older Postman style works too:

```js
// after script
tests['Status code is 200'] = responseCode.code === 200;
tests['Body contains the name'] = responseBody.includes('Ada');

var data = JSON.parse(responseBody);
postman.setEnvironmentVariable('userId', data.id);
console.log(postman.getEnvironmentVariable('userId'), postman.getResponseHeader('Content-Type'));
```

#### Fer's short helpers

These are the helpers from earlier versions of Fer. They still work next to `fer`:

```js
// after script
env.set('token', response.json().token);       // same as fer.environment.set
console.log(env.get('token'));
env.delete('oldToken');

console.log(response.status, response.statusText, response.headers['content-type'], response.body.length);

// assert.* writes a line to Script Output and stops the script when it fails
assert.equal(response.status, 200, 'Expected status 200');
assert.notEqual(response.status, 500, 'Not a server error');
assert.true(response.json().active, 'The user is active');
assert.false(response.json().deleted, 'The user is not deleted');
assert.exists(response.json().id, 'There is an id');
assert.contains(response.body, 'Ada', 'The body mentions Ada');

console.log(random.uuid(), random.int(1, 100), random.string(8));
```

```js
// pre script
// the plain request object can be changed directly
request.headers['X-Request-Id'] = random.uuid();
request.url = request.url + '?debug=1';
request.body = JSON.stringify({ id: random.int(1000, 9999) });
```

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `fer.requestTimeoutMs` | `30000` | How long to wait for a response before the request is cancelled. |
| `fer.scriptTimeoutMs` | `10000` | How long a pre or after script may run, including the requests and timers it starts. |
| `fer.rememberCookies` | `true` | Remember cookies from responses and send them back, like a browser. |
| `fer.openOnStartup` | `true` | Open the panel automatically when the workspace has a `.request` folder. |
| `fer.gitPath` | *(empty)* | Path of the git program for the branch list, pull and push. Empty means `git` from the PATH. |

### Proxy

Fer uses VS Code's `http.proxy` setting when it is set, otherwise the `HTTPS_PROXY`,
`HTTP_PROXY` and `ALL_PROXY` environment variables. Hosts listed in `NO_PROXY` are
always contacted directly.

## Security

Fer executes the scripts stored in request files. The script sandbox keeps scripts
tidy but is **not a security boundary**, so the extension is disabled in
[untrusted workspaces](https://code.visualstudio.com/docs/editor/workspace-trust).
Only trust folders whose request files you would be comfortable running.

## Development

```bash
npm install
npm run compile      # build to out/
npm test             # unit tests (node:test)
npm run test:e2e     # browser tests of the panel (needs Edge or Chrome installed)
npm run lint         # eslint
npm run package      # build a .vsix
```

Press `F5` in VS Code to start an Extension Development Host with the bundled
`sample-workspace`.

```
src/
  extension.ts                 activation, the single Fer panel
  RequestStudioController.ts   message handling between the panel and the files
  services/
    FileSystemService.ts       all disk access for .request and .environments
    EnvironmentService.ts      {{variable}} resolution
    RequestRunner.ts           validate -> pre script -> send -> after script
    RequestService.ts          HTTP client (redirects, proxy, compression, cookies, cancel)
    ScriptEngine.ts            starts a worker thread per script and enforces the time limit
    script/                    what runs inside that thread: the fer API, response assertions
    variables.ts               {{variable}} substitution and the dynamic $variables
    CookieJar.ts               cookies remembered between requests
  webview/webviewHtml.ts       HTML shell of the panel
  test/                        unit tests
media/
  main.js, styles.css          the panel UI
  editors.js                   the code editors: keys, colours, suggestions, JSON checking
  vendor/codemirror/           CodeMirror 5 (refresh with `npm run vendor:codemirror`)
e2e/
  harness.js                   runs the real extension + panel in a browser, without VS Code
  fields.test.js               typing, undo/redo, clipboard, Tab, suggestions, JSON checking
  panel.test.js                tree, sending, responses, environments, files
```
