// Code editors for the Fer panel, built on CodeMirror 5.
//
// Every text field that holds code (URL, headers, body, scripts, the enlarged
// editor and the response viewer) is created here, so they all share the same
// behaviour: undo/redo, Tab handling, bracket pairing, colouring, {{variable}}
// highlighting, autocomplete and live JSON checking.
(function () {
  'use strict';

  const CodeMirror = window.CodeMirror;

  // Supplied by main.js through configure(); the editors need to know about
  // environment variables and how to show a tooltip.
  const host = {
    isVariableDefined: () => false,
    describeVariable: name => name,
    listVariables: () => [],
    listDynamicVariables: () => [],
    showTooltip: () => {},
    hideTooltip: () => {}
  };

  function configure(options) {
    Object.assign(host, options || {});
  }

  function isReady() {
    return typeof CodeMirror === 'function'
      && !!CodeMirror.fold
      && !!CodeMirror.fold.brace
      && typeof CodeMirror.showHint === 'function';
  }

  // ------------------------------------------------------------ script API --

  // What scripts can use. Shown by autocomplete and coloured in the editor.
  // Each entry: { detail, signature?, call?, noArguments?, snippet?, members? }.
  // In a snippet, "|" marks where the cursor goes.
  const call = (signature, detail, extra) => Object.assign({ signature, detail, call: true }, extra || {});
  const value = (detail, members) => (members ? { detail, members } : { detail });

  const SCOPE_MEMBERS = {
    get: call('get(name)', 'read a variable'),
    set: call('set(name, value)', 'save a variable'),
    has: call('has(name)', 'true when the variable exists'),
    unset: call('unset(name)', 'remove a variable'),
    clear: call('clear()', 'remove every variable', { noArguments: true }),
    toObject: call('toObject()', 'all variables as an object', { noArguments: true }),
    replaceIn: call('replaceIn(text)', 'fill {{variables}} in a text')
  };

  const LIST_MEMBERS = {
    get: call('get(name)', 'value for a name'),
    has: call('has(name)', 'true when present'),
    add: call('add({ key, value })', 'add an item'),
    upsert: call('upsert({ key, value })', 'add or replace an item'),
    remove: call('remove(name)', 'remove an item'),
    each: call('each(item => {})', 'visit every item'),
    all: call('all()', 'items as [{ key, value }]', { noArguments: true }),
    toObject: call('toObject()', 'items as an object', { noArguments: true }),
    count: call('count()', 'number of items', { noArguments: true })
  };

  const READ_ONLY_LIST_MEMBERS = {
    get: LIST_MEMBERS.get,
    has: LIST_MEMBERS.has,
    each: LIST_MEMBERS.each,
    all: LIST_MEMBERS.all,
    toObject: LIST_MEMBERS.toObject,
    count: LIST_MEMBERS.count
  };

  const RESPONSE_HAVE = {
    status: call('status(codeOrText)', 'status code or reason'),
    header: call('header(name, value?)', 'a response header'),
    body: call('body(textOrRegex?)', 'a body (matching text)'),
    jsonBody: call('jsonBody(path?, value?)', 'JSON body, optionally a value at a path'),
    jsonSchema: call('jsonSchema(schema)', 'JSON body that fits a schema'),
    responseTime: value('response time, e.g. .below(200)')
  };

  const RESPONSE_BE = {
    ok: value('status 200'),
    success: value('status 2XX'),
    json: value('the body is JSON'),
    error: value('status 4XX or 5XX'),
    clientError: value('status 4XX'),
    serverError: value('status 5XX'),
    redirection: value('status 3XX'),
    accepted: value('status 202'),
    badRequest: value('status 400'),
    unauthorized: value('status 401'),
    forbidden: value('status 403'),
    notFound: value('status 404'),
    rateLimited: value('status 429'),
    withBody: value('has a body')
  };

  const FER_MEMBERS = {
    test: call("test(name, () => { ... })", 'a named check shown under Tests', { snippet: "test('|', () => {\n  \n});" }),
    expect: call('expect(value)', 'start an assertion (Chai)'),
    response: value('the received response', {
      code: value('status code, e.g. 200'),
      status: value('status text, e.g. "OK"'),
      headers: value('response headers', READ_ONLY_LIST_MEMBERS),
      responseTime: value('milliseconds the request took'),
      responseSize: value('size of the body in bytes'),
      text: call('text()', 'body as text', { noArguments: true }),
      json: call('json()', 'body parsed as JSON', { noArguments: true }),
      reason: call('reason()', 'status text', { noArguments: true }),
      cookies: value('cookies the response set', READ_ONLY_LIST_MEMBERS),
      to: value('assert on the response', {
        have: value('to.have...', RESPONSE_HAVE),
        be: value('to.be...', RESPONSE_BE),
        not: value('negate', { have: value('to.not.have...', RESPONSE_HAVE), be: value('to.not.be...', RESPONSE_BE) })
      })
    }),
    request: value('the outgoing request', {
      method: value('HTTP method'),
      url: value('the URL', {
        toString: call('toString()', 'the URL as text', { noArguments: true }),
        query: value('query parameters', LIST_MEMBERS),
        addQueryParams: call('addQueryParams(params)', 'add query parameters'),
        removeQueryParams: call('removeQueryParams(names)', 'remove query parameters'),
        getHost: call('getHost()', 'host name', { noArguments: true }),
        getPath: call('getPath()', 'path', { noArguments: true }),
        getQueryString: call('getQueryString()', 'query string', { noArguments: true }),
        update: call('update(url)', 'replace the URL'),
        protocol: value('http or https'),
        host: value('host as an array of parts'),
        port: value('port'),
        path: value('path as an array of segments')
      }),
      headers: value('request headers', LIST_MEMBERS),
      body: value('request body', {
        raw: value('body text'),
        mode: value('"raw"'),
        update: call('update(textOrObject)', 'replace the body'),
        toString: call('toString()', 'body text', { noArguments: true })
      }),
      name: value('name of the request'),
      id: value('path of the request file')
    }),
    environment: value('variables of the active environment', Object.assign({ name: value('name of the environment') }, SCOPE_MEMBERS)),
    globals: value('variables shared by all environments', SCOPE_MEMBERS),
    collectionVariables: value('variables shared by all requests', SCOPE_MEMBERS),
    variables: value('all scopes; set() lasts for this send only', {
      get: call('get(name)', 'value from the narrowest scope'),
      set: call('set(name, value)', 'set for this send only'),
      has: call('has(name)', 'true when defined in any scope'),
      unset: call('unset(name)', 'remove the local value'),
      toObject: call('toObject()', 'all visible variables', { noArguments: true }),
      replaceIn: call('replaceIn(text)', 'fill {{variables}} in a text')
    }),
    sendRequest: call('sendRequest(urlOrRequest, callback?)', 'send another request', {
      snippet: "sendRequest({\n  url: '|',\n  method: 'GET'\n}, (error, res) => {\n  \n});"
    }),
    cookies: value('cookies for this request', {
      get: call('get(name)', 'cookie value'),
      has: call('has(name)', 'true when present'),
      toObject: call('toObject()', 'cookies as an object', { noArguments: true }),
      jar: call('jar()', 'read and change stored cookies', { noArguments: true })
    }),
    info: value('about this run', {
      eventName: value('"prerequest" or "test"'),
      requestName: value('name of the request'),
      requestId: value('path of the request file'),
      iteration: value('which pass of a folder run this is, from 0'),
      iterationCount: value('how many passes the folder run makes')
    }),
    execution: value('control the run', {
      skipRequest: call('skipRequest()', 'pre script: do not send the request', { noArguments: true }),
      setNextRequest: call('setNextRequest(name)', 'folder run: continue with this request, or null to stop')
    }),
    iterationData: value('data of a collection run (empty in Fer)', {
      get: call('get(name)', 'always undefined'),
      toObject: call('toObject()', 'always {}', { noArguments: true })
    })
  };

  const SCRIPT_API = {
    fer: value('the Fer scripting API', FER_MEMBERS),
    pm: value('same as fer (for scripts copied from Postman)', FER_MEMBERS),
    console: value('log / info / warn / error', {
      log: call('log(...values)', 'write to Script Output'),
      info: call('info(...values)', 'write to Script Output'),
      warn: call('warn(...values)', 'write a warning'),
      error: call('error(...values)', 'write an error')
    }),
    print: call('print(...values)', 'write to Script Output'),
    require: call("require('lodash')", 'lodash, moment, crypto-js, chai, ajv, tv4, uuid, xml2js, cheerio, csv-parse/sync'),
    // Fer's original short helpers
    env: value('environment variables (short form)', {
      get: call('get(name)', 'read a variable'),
      set: call('set(name, value)', 'save a variable to the environment'),
      delete: call('delete(name)', 'remove a variable')
    }),
    request: value('the outgoing request (plain object)', {
      method: value('HTTP method'),
      url: value('URL, before variables are filled in'),
      headers: value('headers object'),
      body: value('body text')
    }),
    response: value('the received response (plain object)', {
      status: value('status code, e.g. 200'),
      statusText: value('status text, e.g. "OK"'),
      headers: value('headers object (lower-case names)'),
      body: value('body text'),
      json: call('json()', 'body parsed as JSON', { noArguments: true })
    }),
    assert: value('simple checks written to Script Output', {
      equal: call('equal(actual, expected, message?)', 'must be equal'),
      notEqual: call('notEqual(actual, expected, message?)', 'must differ'),
      true: call('true(value, message?)', 'must be true'),
      false: call('false(value, message?)', 'must be false'),
      exists: call('exists(value, message?)', 'must not be null/undefined'),
      contains: call('contains(textOrArray, item, message?)', 'must contain the item')
    }),
    random: value('random values', {
      uuid: call('uuid()', 'random UUID', { noArguments: true }),
      int: call('int(min, max)', 'random whole number'),
      string: call('string(length = 12)', 'random letters and digits')
    })
  };

  // Names offered at the start of a statement, in this order.
  const SCRIPT_GLOBAL_ORDER = ['fer', 'console', 'print', 'require', 'env', 'request', 'response', 'assert', 'random'];
  const SCRIPT_API_WORDS = new Set([...Object.keys(SCRIPT_API), 'postman']);

  /** Turns the members of an API node into a list with their names. */
  function apiMembers(members) {
    return Object.keys(members).map(name => Object.assign({ name }, members[name]));
  }

  /** Follows a dotted path such as "fer.response.to" and returns its members, if any. */
  function resolveApiPath(path) {
    let members = SCRIPT_API;
    for (const part of path.split('.')) {
      const node = members && Object.prototype.hasOwnProperty.call(members, part) ? members[part] : undefined;
      if (!node || !node.members) {
        return null;
      }
      members = node.members;
    }
    return members;
  }

  // Ready-made pieces of script, offered above the script editors.
  const SCRIPT_SNIPPETS = {
    pre: [
      { label: 'Set an environment variable', code: "fer.environment.set('name', 'value');" },
      { label: 'Get a variable', code: "const value = fer.variables.get('name');" },
      { label: 'Set a global variable', code: "fer.globals.set('name', 'value');" },
      { label: 'Set a variable for this send only', code: "fer.variables.set('name', 'value');" },
      { label: 'Add or change a header', code: "fer.request.headers.upsert({ key: 'X-Header', value: 'value' });" },
      { label: 'Add a query parameter', code: "fer.request.url.addQueryParams({ name: 'value' });" },
      { label: 'Change the body', code: "const body = JSON.parse(fer.request.body.raw || '{}');\nbody.id = fer.variables.replaceIn('{{$guid}}');\nfer.request.body.update(body);" },
      { label: 'Log in first and keep the token', code: "const login = await fer.sendRequest({\n  url: '{{baseUrl}}/login',\n  method: 'POST',\n  header: { 'Content-Type': 'application/json' },\n  body: { mode: 'raw', raw: JSON.stringify({ username: 'user', password: 'pass' }) }\n});\nfer.environment.set('token', login.json().token);" },
      { label: 'Sign the request (HMAC)', code: "const CryptoJS = require('crypto-js');\nconst signature = CryptoJS.HmacSHA256(fer.request.body.raw, fer.environment.get('secret')).toString();\nfer.request.headers.upsert({ key: 'X-Signature', value: signature });" },
      { label: 'Skip this request', code: "if (!fer.environment.get('token')) {\n  fer.execution.skipRequest();\n}" },
      { label: 'Folder run: only in the first pass', code: "if (fer.info.iteration === 0) {\n  \n}" }
    ],
    after: [
      { label: 'Status code is 200', code: "fer.test('Status code is 200', () => {\n  fer.response.to.have.status(200);\n});" },
      { label: 'Status code is one of', code: "fer.test('Request succeeded', () => {\n  fer.expect(fer.response.code).to.be.oneOf([200, 201, 202]);\n});" },
      { label: 'JSON value check', code: "fer.test('The value is as expected', () => {\n  const data = fer.response.json();\n  fer.expect(data.name).to.equal('expected');\n});" },
      { label: 'Body contains a text', code: "fer.test('Body contains the text', () => {\n  fer.expect(fer.response.text()).to.include('text');\n});" },
      { label: 'Header is present', code: "fer.test('Content-Type is present', () => {\n  fer.response.to.have.header('Content-Type');\n});" },
      { label: 'Response time is below 200 ms', code: "fer.test('Response time is below 200 ms', () => {\n  fer.expect(fer.response.responseTime).to.be.below(200);\n});" },
      { label: 'Validate with a JSON schema', code: "const schema = {\n  type: 'object',\n  required: ['id'],\n  properties: {\n    id: { type: 'number' }\n  }\n};\nfer.test('Body matches the schema', () => {\n  fer.response.to.have.jsonSchema(schema);\n});" },
      { label: 'Save a value from the response', code: "const data = fer.response.json();\nfer.environment.set('token', data.token);" },
      { label: 'Check every item in a list', code: "fer.test('Every item has an id', () => {\n  for (const item of fer.response.json().items) {\n    fer.expect(item).to.have.property('id');\n  }\n});" },
      { label: 'Send another request', code: "fer.sendRequest('{{baseUrl}}/status', (error, res) => {\n  fer.test('Follow-up request works', () => {\n    fer.expect(error).to.equal(null);\n    fer.expect(res).to.have.status(200);\n  });\n});" },
      { label: 'Convert XML to an object', code: "const data = xml2Json(fer.response.text());\nconsole.log(data);" },
      { label: 'Folder run: go to another request next', code: "fer.execution.setNextRequest('request name');" },
      { label: 'Folder run: stop the run here', code: "fer.execution.setNextRequest(null);" }
    ]
  };

  const HEADER_NAMES = [
    'Accept', 'Accept-Encoding', 'Accept-Language', 'Authorization', 'Cache-Control', 'Content-Type',
    'Cookie', 'If-Match', 'If-None-Match', 'Origin', 'Referer', 'User-Agent', 'X-Api-Key',
    'X-Request-Id', 'X-Requested-With'
  ];

  const MIME_TYPES = [
    'application/json', 'application/x-www-form-urlencoded', 'application/xml', 'multipart/form-data',
    'text/plain', 'text/html', '*/*'
  ];

  const HEADER_VALUES = {
    'content-type': MIME_TYPES,
    accept: MIME_TYPES,
    authorization: ['Bearer {{token}}', 'Basic '],
    'cache-control': ['no-cache', 'no-store', 'max-age=0'],
    'accept-encoding': ['gzip, deflate, br']
  };

  // --------------------------------------------------------------- modes --

  if (typeof CodeMirror === 'function') {
    // JavaScript, with the script API names (env, request, assert, ...) coloured
    // as their own token type.
    CodeMirror.defineMode('fer-script', function (config) {
      const javascript = CodeMirror.getMode(config, { name: 'javascript' });
      const mode = Object.assign({}, javascript);
      mode.token = function (stream, state) {
        const style = javascript.token(stream, state);
        if (style === 'variable' && SCRIPT_API_WORDS.has(stream.current())) {
          return 'fer-api';
        }
        return style;
      };
      return mode;
    });

    // URLs: colours the query string so parameters are easy to pick out.
    CodeMirror.defineMode('fer-url', function () {
      return {
        startState: () => ({ inQuery: false, expectValue: false }),
        token(stream, state) {
          if (!state.inQuery) {
            if (stream.sol() && stream.match(/^[a-z][a-z0-9+.-]*:\/\//i)) {
              return 'fer-url-scheme';
            }
            if (stream.eat('?')) {
              state.inQuery = true;
              state.expectValue = false;
              return 'fer-url-punctuation';
            }
            stream.eatWhile(/[^?]/);
            return null;
          }
          if (stream.eat('#')) {
            stream.skipToEnd();
            return null;
          }
          if (stream.eat('&')) {
            state.expectValue = false;
            return 'fer-url-punctuation';
          }
          if (stream.eat('=')) {
            state.expectValue = true;
            return 'fer-url-punctuation';
          }
          stream.eatWhile(/[^&=#]/);
          return state.expectValue ? 'fer-url-value' : 'fer-url-key';
        }
      };
    });
  }

  const JSON_MODE = { name: 'javascript', json: true };

  function looksLikeGraphql(text) {
    const compact = String(text || '').trimStart();
    if (/^(query|mutation|subscription|fragment)\b/i.test(compact)) {
      return true;
    }
    // "{ users { id } }" is GraphQL shorthand, but "{name: 1}" is JSON with a
    // forgotten quote, which deserves a JSON error message instead.
    if (/^\{\s*[A-Za-z_]/.test(compact)) {
      return !/^\{\s*[A-Za-z_]\w*\s*:\s*(["'\d\[{-]|true\b|false\b|null\b)/.test(compact);
    }
    return false;
  }

  function looksLikeJson(text) {
    const compact = String(text || '').trimStart();
    return (compact.startsWith('{') || compact.startsWith('[')) && !looksLikeGraphql(compact);
  }

  function modeForKind(kind, text) {
    switch (kind) {
      case 'headers':
      case 'json':
        return JSON_MODE;
      case 'body':
        return !String(text || '').trim() || looksLikeJson(text) ? JSON_MODE : 'text/plain';
      case 'script':
        return 'fer-script';
      case 'url':
        return 'fer-url';
      default:
        return 'text/plain';
    }
  }

  // Highlights {{variables}} on top of whatever the mode coloured.
  const variableOverlay = {
    token(stream) {
      const match = stream.match(/\{\{([^{}]*)\}\}/);
      if (match) {
        return host.isVariableDefined(match[1].trim()) ? 'fer-var' : 'fer-var fer-var-missing';
      }
      while (stream.next() != null && !stream.match(/\{\{/, false)) {
        // advance to the next candidate
      }
      return null;
    }
  };

  // ------------------------------------------------------- JSON checking --

  // Replaces {{placeholders}} that stand where a JSON value is expected, e.g.
  // { "id": {{userId}} }, by a number of the same length, so positions still
  // line up with the original text.
  function maskPlaceholders(text) {
    let out = '';
    let inString = false;
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (inString) {
        out += ch;
        if (ch === '\\') {
          out += text[i + 1] ?? '';
          i += 2;
          continue;
        }
        if (ch === '"') {
          inString = false;
        }
        i++;
        continue;
      }
      if (ch === '"') {
        inString = true;
        out += ch;
        i++;
        continue;
      }
      if (ch === '{' && text[i + 1] === '{') {
        const end = text.indexOf('}}', i + 2);
        if (end !== -1 && !/[{}"\n]/.test(text.slice(i + 2, end))) {
          out += '0' + ' '.repeat(end + 1 - i);
          i = end + 2;
          continue;
        }
      }
      out += ch;
      i++;
    }
    return out;
  }

  // A small strict JSON checker. Unlike JSON.parse it always knows where the
  // problem is and explains the usual mistakes in plain words.
  // Returns null when the text is valid JSON, otherwise { pos, message }.
  function findJsonError(text) {
    const length = text.length;
    let i = 0;

    const fail = (message, pos = i) => {
      throw { ferJsonError: true, pos: Math.min(pos, length), message };
    };
    const skipSpace = () => {
      while (i < length && (text[i] === ' ' || text[i] === '\n' || text[i] === '\r' || text[i] === '\t')) {
        i++;
      }
    };
    const wordAt = pos => (/^[A-Za-z_$][\w$]*/.exec(text.slice(pos, pos + 40)) || [''])[0];

    function parseString() {
      const start = i;
      i++;
      while (i < length) {
        const ch = text[i];
        if (ch === '"') {
          i++;
          return;
        }
        if (ch === '\n' || ch === '\r') {
          fail('The text is missing its closing double quote (")', start);
        }
        if (ch === '\\') {
          const next = text[i + 1];
          if (next === 'u') {
            if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) {
              fail('\\u must be followed by 4 hex digits');
            }
            i += 6;
            continue;
          }
          if (next === undefined || !'"\\/bfnrt'.includes(next)) {
            fail('Unknown escape sequence. To write a backslash use \\\\');
          }
          i += 2;
          continue;
        }
        if (ch < ' ') {
          fail('Tabs and control characters are not allowed inside text; use \\t or \\n');
        }
        i++;
      }
      fail('The text is missing its closing double quote (")', start);
    }

    function parseNumber() {
      const match = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i, i + 80));
      if (!match) {
        fail('This is not a valid number');
      }
      i += match[0].length;
      if (i < length && /[\w.]/.test(text[i])) {
        fail('This is not a valid number (numbers cannot start with 0 or contain letters)', i - match[0].length);
      }
    }

    function parseValue() {
      skipSpace();
      if (i >= length) {
        fail('A value is missing here');
      }
      const ch = text[i];
      if (ch === '{') return parseObject();
      if (ch === '[') return parseArray();
      if (ch === '"') return parseString();
      if (ch === '\'') fail('Use double quotes (") instead of single quotes');
      if (ch === '-' || (ch >= '0' && ch <= '9')) return parseNumber();

      const word = wordAt(i);
      if (word === 'true' || word === 'false' || word === 'null') {
        i += word.length;
        return undefined;
      }
      if (word) {
        const lower = word.toLowerCase();
        if (lower === 'true' || lower === 'false' || lower === 'null') {
          fail(`Write ${lower} in lower case`);
        }
        if (word === 'undefined' || word === 'NaN' || word === 'Infinity') {
          fail(`${word} does not exist in JSON; use null or a number`);
        }
        fail(`Text values need double quotes: "${word}"`);
      }
      if (ch === ',') fail('There is an extra comma here');
      if (ch === '}' || ch === ']') fail(`A value is missing before ${ch}`);
      return fail(`Unexpected character ${ch}`);
    }

    function parseObject() {
      const start = i;
      let lastComma = i;
      i++;
      skipSpace();
      if (text[i] === '}') {
        i++;
        return;
      }
      for (;;) {
        skipSpace();
        if (i >= length) fail('This { is never closed with }', start);
        if (text[i] === '}') fail('Remove this comma: a comma is not allowed before }', lastComma);
        if (text[i] === '\'') fail('Property names need double quotes ("), not single quotes');
        if (text[i] !== '"') {
          const word = wordAt(i);
          fail(word ? `Property names need double quotes: "${word}"` : 'A property name in double quotes is expected here');
        }
        parseString();
        skipSpace();
        if (text[i] !== ':') fail('A colon (:) is expected after the property name');
        i++;
        parseValue();
        skipSpace();
        if (text[i] === ',') {
          lastComma = i;
          i++;
          continue;
        }
        if (text[i] === '}') {
          i++;
          return;
        }
        if (i >= length) fail('This { is never closed with }', start);
        fail(text[i] === '"' ? 'A comma is missing between these properties' : 'A comma or } is expected here');
      }
    }

    function parseArray() {
      const start = i;
      let lastComma = i;
      i++;
      skipSpace();
      if (text[i] === ']') {
        i++;
        return;
      }
      for (;;) {
        skipSpace();
        if (i >= length) fail('This [ is never closed with ]', start);
        if (text[i] === ']') fail('Remove this comma: a comma is not allowed before ]', lastComma);
        parseValue();
        skipSpace();
        if (text[i] === ',') {
          lastComma = i;
          i++;
          continue;
        }
        if (text[i] === ']') {
          i++;
          return;
        }
        if (i >= length) fail('This [ is never closed with ]', start);
        fail('A comma or ] is expected here');
      }
    }

    try {
      parseValue();
      skipSpace();
      if (i < length) {
        fail('Unexpected text after the end of the JSON');
      }
      return null;
    } catch (error) {
      if (error && error.ferJsonError) {
        return { pos: error.pos, message: error.message };
      }
      throw error;
    }
  }

  /**
   * Checks JSON text that may contain {{placeholders}}.
   * Returns { ok: true } or { ok: false, message, line, column } (zero based).
   */
  function validateJson(text, options) {
    const source = String(text ?? '');
    if (!source.trim()) {
      return { ok: true, empty: true };
    }

    const masked = maskPlaceholders(source);
    const problem = findJsonError(masked);
    if (problem) {
      const before = masked.slice(0, problem.pos);
      const line = before.split('\n').length - 1;
      const column = problem.pos - (before.lastIndexOf('\n') + 1);
      return { ok: false, message: problem.message, line, column };
    }

    if (options && options.requireObject && !masked.trimStart().startsWith('{')) {
      return { ok: false, message: 'Headers must be an object, for example { "Accept": "application/json" }', line: 0, column: 0 };
    }
    return { ok: true };
  }

  function attachJsonValidation(cm, kind, statusElement) {
    let timer = null;
    let markedLine = null;

    const clearMark = () => {
      if (markedLine) {
        cm.removeLineClass(markedLine, 'background', 'fer-json-error-line');
        markedLine = null;
      }
    };

    const run = () => {
      timer = null;
      clearMark();
      const text = cm.getValue();
      const shouldCheck = kind === 'headers' || kind === 'json' || looksLikeJson(text);
      const result = shouldCheck ? validateJson(text, { requireObject: kind === 'headers' }) : { ok: true };

      cm.state.ferJsonProblem = result.ok ? null : result;
      if (!result.ok) {
        markedLine = cm.addLineClass(Math.min(result.line, cm.lastLine()), 'background', 'fer-json-error-line');
      }
      if (statusElement) {
        statusElement.textContent = result.ok ? '' : `Line ${result.line + 1}: ${result.message}`;
        statusElement.classList.toggle('hidden', result.ok);
      }
    };

    cm.on('change', () => {
      clearTimeout(timer);
      timer = setTimeout(run, 250);
    });
    run();
    cm.ferValidateNow = run;
  }

  // -------------------------------------------------------- autocomplete --

  function renderHint(element, _data, completion) {
    const label = document.createElement('span');
    label.className = 'fer-hint-label';
    label.textContent = completion.displayText || completion.text;
    element.appendChild(label);
    if (completion.detail) {
      const detail = document.createElement('span');
      detail.className = 'fer-hint-detail';
      detail.textContent = completion.detail;
      element.appendChild(detail);
    }
  }

  function rankByPrefix(items, prefix, getName) {
    const lower = prefix.toLowerCase();
    const starts = [];
    const contains = [];
    for (const item of items) {
      const name = getName(item).toLowerCase();
      if (name.startsWith(lower)) {
        starts.push(item);
      } else if (lower.length >= 2 && name.includes(lower)) {
        // "type" also finds "Content-Type"; a single letter would match too much.
        contains.push(item);
      }
    }
    return starts.concat(contains);
  }

  function variableHints(cm, cursor, before, after) {
    const match = /\{\{\s*([^{}\s]*)$/.exec(before);
    if (!match) {
      return null;
    }

    const alreadyClosed = /^\s*\}\}/.test(after);
    // "{{$" offers the dynamic variables ($guid, $randomEmail, ...); they are
    // many, so they only show once the "$" is typed.
    const candidates = match[1].startsWith('$')
      ? host.listDynamicVariables().map(name => ({ name, value: 'generated when sent' }))
      : host.listVariables();
    const list = rankByPrefix(candidates, match[1], variable => variable.name).map(variable => ({
      text: variable.name + (alreadyClosed ? '' : '}}'),
      displayText: variable.name,
      detail: variable.value === '' ? '(empty)' : truncate(variable.value, 40),
      render: renderHint
    }));

    return {
      list,
      from: CodeMirror.Pos(cursor.line, cursor.ch - match[1].length),
      to: cursor
    };
  }

  function apiCompletion(item) {
    return {
      text: item.name,
      displayText: item.signature || item.name,
      detail: item.detail,
      render: renderHint,
      hint(cm, data) {
        if (!item.call) {
          cm.replaceRange(item.name, data.from, data.to, 'complete');
          return;
        }
        // Do not add a second "(" when one is already there.
        const rest = cm.getLine(data.to.line).slice(data.to.ch);
        if (rest.startsWith('(')) {
          cm.replaceRange(item.name, data.from, data.to, 'complete');
          return;
        }
        if (item.snippet) {
          insertSnippet(cm, item.snippet, data.from, data.to);
          return;
        }
        cm.replaceRange(`${item.name}()`, data.from, data.to, 'complete');
        if (!item.noArguments) {
          const end = cm.getCursor();
          cm.setCursor(CodeMirror.Pos(end.line, end.ch - 1));
        }
      }
    };
  }

  /**
   * Inserts a multi-line piece of code, indented like the line it lands on.
   * A "|" in the snippet marks where the cursor should end up.
   */
  function insertSnippet(cm, snippet, from, to) {
    const indent = /^\s*/.exec(cm.getLine(from.line))[0];
    const lines = snippet.split('\n').map((line, index) => (index === 0 ? line : indent + line));
    const text = lines.join('\n');
    const marker = text.indexOf('|');
    const clean = marker === -1 ? text : text.slice(0, marker) + text.slice(marker + 1);

    cm.replaceRange(clean, from, to || from, 'complete');
    if (marker !== -1) {
      cm.setCursor(cm.posFromIndex(cm.indexFromPos(from) + marker));
    }
    cm.focus();
  }

  // The object path before the cursor, e.g. "fer.response.to" in "fer.response.to.ha".
  const API_PATH_PATTERN = /(?:^|[^\w$.])((?:fer|pm|env|request|response|assert|random|console)(?:\.\w+)*)\.(\w*)$/;

  function scriptHints(cm, cursor, before) {
    const member = API_PATH_PATTERN.exec(before);
    if (member) {
      const members = resolveApiPath(member[1]);
      if (!members) {
        return null;
      }
      const list = rankByPrefix(apiMembers(members), member[2], item => item.name).map(apiCompletion);
      return { list, from: CodeMirror.Pos(cursor.line, cursor.ch - member[2].length), to: cursor };
    }

    const word = /(?:^|[^\w$.])([A-Za-z_$][\w$]*)$/.exec(before);
    const prefix = word ? word[1] : '';
    if (!word && /[\w$.]$/.test(before)) {
      return null;
    }
    const candidates = SCRIPT_GLOBAL_ORDER
      .filter(name => name.toLowerCase().startsWith(prefix.toLowerCase()) && name !== prefix)
      .map(name => Object.assign({ name }, SCRIPT_API[name]));
    return {
      list: candidates.map(apiCompletion),
      from: CodeMirror.Pos(cursor.line, cursor.ch - prefix.length),
      to: cursor
    };
  }

  // Describes the JSON string the cursor is in, for header name/value hints.
  function stringContext(cm, cursor) {
    const token = cm.getTokenAt(cursor);
    if (!token.type || !/\bstring\b/.test(token.type) || token.string[0] !== '"') {
      return null;
    }
    const closed = token.string.length > 1 && token.string.endsWith('"');
    const from = token.start + 1;
    const to = closed ? token.end - 1 : token.end;
    if (cursor.ch < from || cursor.ch > to) {
      return null;
    }
    const line = cm.getLine(cursor.line);
    return {
      isProperty: /\bproperty\b/.test(token.type),
      from: CodeMirror.Pos(cursor.line, from),
      to: CodeMirror.Pos(cursor.line, to),
      typed: line.slice(from, cursor.ch),
      textBefore: line.slice(0, token.start)
    };
  }

  function headerHints(cm, cursor) {
    const context = stringContext(cm, cursor);
    if (!context) {
      return null;
    }

    let values;
    if (context.isProperty) {
      values = HEADER_NAMES;
    } else {
      const key = /"([^"]*)"\s*:\s*$/.exec(context.textBefore);
      values = key ? HEADER_VALUES[key[1].toLowerCase()] : null;
    }
    if (!values) {
      return null;
    }

    const list = rankByPrefix(values, context.typed, value => value)
      .filter(value => value !== context.typed)
      .map(value => ({ text: value, render: renderHint }));
    return { list, from: context.from, to: context.to };
  }

  function createHintProvider(kind) {
    return function (cm) {
      const cursor = cm.getCursor();
      const line = cm.getLine(cursor.line);
      const before = line.slice(0, cursor.ch);
      const after = line.slice(cursor.ch);

      let result = variableHints(cm, cursor, before, after);
      if (!result && kind === 'script') {
        result = scriptHints(cm, cursor, before);
      }
      if (!result && kind === 'headers') {
        result = headerHints(cm, cursor);
      }
      return result && result.list.length ? result : null;
    };
  }

  // Decides whether typing should open the suggestion list by itself.
  function shouldAutoHint(cm, kind) {
    const cursor = cm.getCursor();
    const before = cm.getLine(cursor.line).slice(0, cursor.ch);

    if (/\{\{\s*[^{}\s]*$/.test(before)) {
      return true;
    }
    if (kind === 'script') {
      const member = API_PATH_PATTERN.exec(before);
      if (member) {
        return !!resolveApiPath(member[1]);
      }
      // Top-level names only after two typed letters, to stay out of the way.
      const word = /(?:^|[^\w$.])([A-Za-z_$][\w$]+)$/.exec(before);
      if (word) {
        const token = cm.getTokenAt(cursor);
        return !/\b(string|comment)\b/.test(token.type || '');
      }
      return false;
    }
    if (kind === 'headers') {
      const context = stringContext(cm, cursor);
      if (!context) {
        return false;
      }
      return context.isProperty || /"([^"]*)"\s*:\s*$/.test(context.textBefore);
    }
    return false;
  }

  function truncate(text, max) {
    const value = String(text);
    return value.length > max ? value.slice(0, max - 1) + '...' : value;
  }

  // ------------------------------------------------------ fold persistence --

  // A signature for a foldable opener line ("...": { , [ , ...) that stays stable
  // while unrelated parts of the document change, so folds can be re-applied after
  // the editor is rebuilt.
  function foldSignature(cm, line) {
    const text = cm.getLine(line);
    if (text == null) {
      return null;
    }
    const trimmed = text.trim();
    if (!/[{[]$/.test(trimmed)) {
      return null;
    }
    let occurrence = 0;
    for (let i = 0; i < line; i++) {
      if ((cm.getLine(i) || '').trim() === trimmed) {
        occurrence++;
      }
    }
    return trimmed + '#' + occurrence;
  }

  function captureFolds(cm, store) {
    Object.keys(store).forEach(key => delete store[key]);
    cm.getAllMarks().forEach(mark => {
      if (!mark.__isFold) {
        return;
      }
      const range = mark.find();
      if (range && range.from) {
        const signature = foldSignature(cm, range.from.line);
        if (signature) {
          store[signature] = true;
        }
      }
    });
  }

  function restoreFolds(cm, store) {
    cm.operation(() => {
      for (let line = 0; line < cm.lineCount(); line++) {
        const signature = foldSignature(cm, line);
        if (signature && store[signature]) {
          cm.foldCode({ line, ch: 0 }, null, 'fold');
        }
      }
    });
  }

  // --------------------------------------------------------------- create --

  function buildKeyMap(kind, options) {
    if (kind === 'url') {
      return {
        // Leave Tab to the browser so it moves to the next field.
        Tab: false,
        'Shift-Tab': false,
        Enter: cm => {
          if (options.onEnter) {
            options.onEnter(cm);
          }
        },
        'Ctrl-Space': 'autocomplete',
        'Cmd-Space': 'autocomplete'
      };
    }

    const keys = {
      Tab: cm => {
        if (cm.somethingSelected()) {
          cm.execCommand('indentMore');
        } else {
          cm.execCommand('insertSoftTab');
        }
      },
      'Shift-Tab': 'indentLess',
      'Ctrl-Space': 'autocomplete',
      'Cmd-Space': 'autocomplete',
      'Ctrl-Q': cm => cm.foldCode(cm.getCursor()),
      'Cmd-Q': cm => cm.foldCode(cm.getCursor()),
      'Ctrl-D': 'selectNextOccurrence',
      'Cmd-D': 'selectNextOccurrence',
      'Alt-Up': 'swapLineUp',
      'Alt-Down': 'swapLineDown',
      'Shift-Alt-Down': 'duplicateLine',
      'Shift-Alt-Up': 'duplicateLine',
      'Shift-Ctrl-K': 'deleteLine',
      'Shift-Cmd-K': 'deleteLine',
      Esc: cm => {
        if (cm.listSelections().length > 1) {
          cm.setCursor(cm.getCursor());
          return undefined;
        }
        return CodeMirror.Pass;
      }
    };

    if (kind === 'script') {
      keys['Ctrl-/'] = 'toggleComment';
      keys['Cmd-/'] = 'toggleComment';
    }
    if (options.onFormat) {
      keys['Shift-Alt-F'] = () => options.onFormat();
    }
    if (options.readOnly) {
      // Nothing to indent in a read-only viewer: let Tab move the focus.
      keys.Tab = false;
      keys['Shift-Tab'] = false;
    }
    return keys;
  }

  /**
   * Turns a <textarea> into a code editor.
   *
   * kind: 'url' | 'headers' | 'body' | 'json' | 'script' | 'text'
   * options: readOnly, autofocus, placeholder, lineNumbers, foldStore,
   *          viewportMargin, statusElement, onChange(cm), onEnter(cm), onFormat()
   *
   * The textarea stays in the DOM (hidden) and always holds the current value.
   */
  function create(textarea, kind, options) {
    const settings = options || {};
    const singleLine = kind === 'url';
    const foldable = !singleLine && kind !== 'text';
    const gutters = [];
    if (settings.lineNumbers) gutters.push('CodeMirror-linenumbers');
    if (foldable) gutters.push('CodeMirror-foldgutter');

    const cm = CodeMirror.fromTextArea(textarea, {
      mode: modeForKind(kind, textarea.value),
      lineNumbers: !!settings.lineNumbers,
      lineWrapping: !singleLine,
      tabSize: 2,
      indentUnit: 2,
      indentWithTabs: false,
      smartIndent: true,
      electricChars: true,
      matchBrackets: true,
      autoCloseBrackets: !settings.readOnly,
      styleActiveLine: !settings.readOnly && !singleLine,
      foldGutter: foldable,
      gutters,
      foldOptions: { widget: ' ... ', rangeFinder: CodeMirror.fold.brace },
      viewportMargin: settings.viewportMargin === undefined ? Infinity : settings.viewportMargin,
      // A short pause while typing starts a new undo step, so Ctrl+Z takes back
      // the last few words rather than everything typed in the last second.
      historyEventDelay: 400,
      readOnly: !!settings.readOnly,
      placeholder: settings.placeholder || '',
      autofocus: !!settings.autofocus,
      scrollbarStyle: singleLine ? 'null' : 'native',
      hintOptions: {
        hint: createHintProvider(kind),
        completeSingle: false,
        closeOnUnfocus: true
      },
      extraKeys: buildKeyMap(kind, settings)
    });

    cm.ferKind = kind;
    cm.addOverlay(variableOverlay);
    cm.getWrapperElement().classList.add(`fer-editor-${kind}`);
    if (singleLine) {
      cm.getWrapperElement().classList.add('fer-editor-single-line');
      // A pasted or dropped multi-line text becomes one line.
      cm.on('beforeChange', (_cm, change) => {
        if (change.text.length > 1 && change.update) {
          change.update(change.from, change.to, [change.text.join('').trim()]);
        }
      });
    }

    // The body switches between JSON and plain text colouring as its content changes.
    let currentMode = cm.getOption('mode');
    const syncMode = () => {
      if (kind !== 'body') {
        return;
      }
      const wanted = modeForKind('body', cm.getValue());
      if (wanted !== currentMode) {
        currentMode = wanted;
        cm.setOption('mode', wanted);
      }
    };

    cm.on('change', (_cm, change) => {
      textarea.value = cm.getValue();
      syncMode();
      if (settings.onChange) {
        settings.onChange(cm, change);
      }
    });

    if (!settings.readOnly) {
      // Open suggestions while typing where they are clearly useful.
      cm.on('changes', (_cm, changes) => {
        const last = changes[changes.length - 1];
        const typed = last.origin === '+input' || last.origin === undefined || last.origin === null;
        if (!typed || cm.state.completionActive || !cm.hasFocus()) {
          return;
        }
        if (shouldAutoHint(cm, kind)) {
          cm.showHint();
        }
      });

      if (kind === 'headers' || kind === 'body' || kind === 'json') {
        attachJsonValidation(cm, kind, settings.statusElement || null);
      }
    }

    // Hovering a {{variable}} shows its value.
    const wrapper = cm.getWrapperElement();
    wrapper.addEventListener('mousemove', event => {
      const target = event.target;
      if (!target || !target.classList || !target.classList.contains('cm-fer-var')) {
        host.hideTooltip();
        return;
      }
      const name = target.textContent.replace(/^\{\{\s*/, '').replace(/\s*\}\}$/, '').trim();
      host.showTooltip(host.describeVariable(name), event.clientX, event.clientY);
    });
    wrapper.addEventListener('mouseleave', () => host.hideTooltip());

    if (settings.foldStore && foldable) {
      restoreFolds(cm, settings.foldStore);
      const persist = () => captureFolds(cm, settings.foldStore);
      cm.on('fold', persist);
      cm.on('unfold', persist);
    }

    setTimeout(() => cm.refresh(), 0);
    return cm;
  }

  // Replaces the whole text as one undoable step, keeping the cursor close to
  // where it was. Does nothing when the text is already the same.
  function setValuePreservingCursor(cm, text) {
    if (cm.getValue() === text) {
      return false;
    }
    const cursor = cm.getCursor();
    const scroll = cm.getScrollInfo();
    cm.setValue(text);
    const line = Math.min(cursor.line, cm.lastLine());
    cm.setCursor(CodeMirror.Pos(line, Math.min(cursor.ch, cm.getLine(line).length)));
    cm.scrollTo(scroll.left, scroll.top);
    return true;
  }

  // Re-paints {{variable}} highlights after the variable values changed.
  function refreshVariables(cm) {
    cm.setOption('mode', cm.getOption('mode'));
  }

  // --------------------------------------------------------- header table --

  /**
   * A key/value table that edits the same data as the headers JSON editor.
   *
   * getHeaders(): returns the current headers as an object, or null when the
   *               JSON is not a valid object.
   * setHeaders(object): writes the headers back.
   */
  function createHeaderTable(container, api) {
    let rows = [];
    let writing = false;

    const namesList = ensureDatalist('ferHeaderNames', HEADER_NAMES);

    function ensureDatalist(id, values) {
      let list = document.getElementById(id);
      if (!list) {
        list = document.createElement('datalist');
        list.id = id;
        document.body.appendChild(list);
      }
      list.innerHTML = '';
      values.forEach(value => {
        const option = document.createElement('option');
        option.value = value;
        list.appendChild(option);
      });
      return list;
    }

    function valueSuggestions(name) {
      const known = HEADER_VALUES[String(name || '').trim().toLowerCase()] || [];
      const variables = host.listVariables().map(variable => `{{${variable.name}}}`);
      return known.concat(variables);
    }

    function write() {
      const headers = {};
      rows.forEach(row => {
        const name = row.name.value.trim();
        if (name) {
          headers[name] = row.value.value;
        }
      });
      writing = true;
      try {
        api.setHeaders(headers);
      } finally {
        writing = false;
      }
    }

    function addRow(name, value) {
      const element = document.createElement('div');
      element.className = 'header-row';

      const nameInput = document.createElement('input');
      nameInput.className = 'header-name';
      nameInput.placeholder = 'Header';
      nameInput.spellcheck = false;
      nameInput.autocomplete = 'off';
      nameInput.setAttribute('list', namesList.id);
      nameInput.setAttribute('aria-label', 'Header name');
      nameInput.value = name;

      const valueInput = document.createElement('input');
      valueInput.className = 'header-value';
      valueInput.placeholder = 'Value';
      valueInput.spellcheck = false;
      valueInput.autocomplete = 'off';
      valueInput.setAttribute('aria-label', 'Header value');
      valueInput.value = value;

      const valuesList = document.createElement('datalist');
      valuesList.id = `ferHeaderValues${Math.random().toString(36).slice(2)}`;
      valueInput.setAttribute('list', valuesList.id);
      const fillValues = () => {
        valuesList.innerHTML = '';
        valueSuggestions(nameInput.value).forEach(suggestion => {
          const option = document.createElement('option');
          option.value = suggestion;
          valuesList.appendChild(option);
        });
      };
      fillValues();

      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'header-remove';
      removeButton.title = 'Remove this header';
      removeButton.setAttribute('aria-label', 'Remove this header');
      removeButton.textContent = 'x';

      const row = { element, name: nameInput, value: valueInput };

      const onInput = () => {
        fillValues();
        ensureTrailingEmptyRow();
        write();
      };
      nameInput.addEventListener('input', onInput);
      valueInput.addEventListener('input', onInput);
      removeButton.addEventListener('click', () => {
        rows = rows.filter(candidate => candidate !== row);
        element.remove();
        ensureTrailingEmptyRow();
        write();
      });

      element.appendChild(nameInput);
      element.appendChild(valueInput);
      element.appendChild(removeButton);
      element.appendChild(valuesList);
      container.appendChild(element);
      rows.push(row);
      return row;
    }

    function ensureTrailingEmptyRow() {
      const last = rows[rows.length - 1];
      if (!last || last.name.value || last.value.value) {
        addRow('', '');
      }
    }

    function render() {
      const headers = api.getHeaders();
      container.innerHTML = '';
      rows = [];
      if (!headers) {
        return false;
      }
      Object.entries(headers).forEach(([name, value]) => addRow(name, String(value)));
      ensureTrailingEmptyRow();
      return true;
    }

    return {
      render,
      // Called when the JSON changed elsewhere; ignores changes the table made itself.
      syncFromSource() {
        if (!writing) {
          render();
        }
      }
    };
  }

  window.FerEditors = {
    configure,
    isReady,
    create,
    insertSnippet: (cm, code) => {
      // Start on a fresh line unless the cursor already is on an empty one.
      const cursor = cm.getCursor();
      const line = cm.getLine(cursor.line);
      if (line.trim()) {
        cm.setCursor(CodeMirror.Pos(cursor.line, line.length));
        cm.replaceSelection('\n', 'end', 'complete');
        cm.execCommand('indentAuto');
      }
      insertSnippet(cm, code, cm.getCursor());
    },
    snippets: SCRIPT_SNIPPETS,
    createHeaderTable,
    setValuePreservingCursor,
    refreshVariables,
    validateJson,
    looksLikeJson,
    looksLikeGraphql
  };
})();
