/**
 * Chai assertions for responses, so scripts can write
 *   fer.response.to.have.status(200)
 *   fer.response.to.be.ok
 *   fer.response.to.have.jsonBody('user.name', 'Ada')
 * These mirror the assertions Postman adds to Chai.
 */

interface ResponseLike {
  code: number;
  status: string;
  headers: { has(name: string): boolean; get(name: string): string | undefined };
  responseTime: number;
  responseSize: number;
  text(): string;
  json(): any;
}

const STATUS_PROPERTIES: Array<[string, (code: number) => boolean, string]> = [
  ['info', code => code >= 100 && code < 200, '1XX'],
  ['success', code => code >= 200 && code < 300, '2XX'],
  ['redirection', code => code >= 300 && code < 400, '3XX'],
  ['clientError', code => code >= 400 && code < 500, '4XX'],
  ['serverError', code => code >= 500 && code < 600, '5XX'],
  ['error', code => code >= 400 && code < 600, '4XX or 5XX'],
  ['ok', code => code === 200, '200'],
  ['accepted', code => code === 202, '202'],
  ['badRequest', code => code === 400, '400'],
  ['unauthorized', code => code === 401, '401'],
  ['unauthorised', code => code === 401, '401'],
  ['forbidden', code => code === 403, '403'],
  ['notFound', code => code === 404, '404'],
  ['notAcceptable', code => code === 406, '406'],
  ['rateLimited', code => code === 429, '429']
];

/** Reads "a.b[0].c" from an object. Returns undefined when any step is missing. */
export function readPath(value: any, path: string): any {
  const steps = String(path).replace(/\[(\w+)\]/g, '.$1').split('.').filter(step => step !== '');
  let current = value;
  for (const step of steps) {
    if (current === undefined || current === null) {
      return undefined;
    }
    current = current[step];
  }
  return current;
}

export function ferChaiPlugin(loadAjv: () => any) {
  return function (chai: any, utils: any) {
    const Assertion = chai.Assertion;
    const response = (assertion: any): ResponseLike => assertion._obj;

    const isResponse = (value: any) => !!value && typeof value === 'object' && typeof value.code === 'number' && typeof value.text === 'function';

    for (const [name, matches, description] of STATUS_PROPERTIES) {
      const check = function (this: any) {
        const code = response(this).code;
        this.assert(
          matches(code),
          `expected response to have status code ${description} but got ${code}`,
          `expected response to not have status code ${description} but got ${code}`
        );
      };

      if (name === 'ok') {
        // Chai already has .ok ("is truthy"); keep that meaning for everything that is not a response.
        Assertion.overwriteProperty('ok', (original: any) => function (this: any) {
          if (isResponse(this._obj)) {
            check.call(this);
          } else {
            original.call(this);
          }
        });
      } else {
        Assertion.addProperty(name, check);
      }
    }

    Assertion.addProperty('json', function (this: any) {
      let isJson = true;
      try {
        response(this).json();
      } catch {
        isJson = false;
      }
      this.assert(isJson, 'expected response body to be a valid json', 'expected response body not to be a valid json');
    });

    Assertion.addProperty('withBody', function (this: any) {
      const text = response(this).text();
      this.assert(text.length > 0, 'expected response to have content in body', 'expected response to not have content in body');
    });

    /** .status(200) checks the code, .status('OK') the reason text. */
    Assertion.addMethod('status', function (this: any, expected: number | string) {
      const target = response(this);
      if (typeof expected === 'number') {
        this.assert(
          target.code === expected,
          `expected response to have status code ${expected} but got ${target.code}`,
          `expected response to not have status code ${expected}`
        );
        return;
      }
      this.assert(
        target.status === expected,
        `expected response to have status reason '${expected}' but got '${target.status}'`,
        `expected response to not have status reason '${expected}'`
      );
    });

    Assertion.addMethod('statusCode', function (this: any, expected: number) {
      const code = response(this).code;
      this.assert(code === Number(expected), `expected response to have status code ${expected} but got ${code}`, `expected response to not have status code ${expected}`);
    });

    Assertion.addMethod('statusReason', function (this: any, expected: string) {
      const reason = response(this).status;
      this.assert(reason === expected, `expected response to have status reason '${expected}' but got '${reason}'`, `expected response to not have status reason '${expected}'`);
    });

    Assertion.addMethod('statusCodeClass', function (this: any, expected: number) {
      const actual = Math.floor(response(this).code / 100);
      this.assert(actual === Number(expected), `expected response code to be ${expected}XX but found ${response(this).code}`, `expected response code to not be ${expected}XX`);
    });

    Assertion.addMethod('header', function (this: any, name: string, value?: unknown) {
      const headers = response(this).headers;
      this.assert(headers.has(name), `expected response to have header with key '${name}'`, `expected response to not have header with key '${name}'`);
      if (value !== undefined && !utils.flag(this, 'negate')) {
        const actual = headers.get(name);
        this.assert(actual === String(value), `expected '${name}' response header to be '${value}' but got '${actual}'`, `expected '${name}' response header to not be '${value}'`);
      }
    });

    /** .body() - has a body; .body('text') - equals; .body(/regex/) - matches. */
    Assertion.addMethod('body', function (this: any, expected?: string | RegExp) {
      const text = response(this).text();
      if (expected === undefined) {
        this.assert(text.length > 0, 'expected response to have content in body', 'expected response to not have content in body');
      } else if (expected instanceof RegExp || Object.prototype.toString.call(expected) === '[object RegExp]') {
        this.assert((expected as RegExp).test(text), `expected response body text to match ${expected} but got '${preview(text)}'`, `expected response body text to not match ${expected}`);
      } else {
        this.assert(text === String(expected), `expected response body to equal '${preview(String(expected))}' but got '${preview(text)}'`, `expected response body to not equal '${preview(String(expected))}'`);
      }
    });

    /**
     * .jsonBody()            - the body is JSON
     * .jsonBody({ a: 1 })    - the body deep-equals the object
     * .jsonBody('a.b')       - the path exists
     * .jsonBody('a.b', 1)    - the value at the path deep-equals 1
     */
    Assertion.addMethod('jsonBody', function (this: any, pathOrValue?: unknown, expected?: unknown) {
      let body: any;
      let isJson = true;
      try {
        body = response(this).json();
      } catch {
        isJson = false;
      }
      if (!isJson || arguments.length === 0) {
        this.assert(isJson, 'expected response body to be a valid json', 'expected response body not to be a valid json');
        return;
      }

      if (typeof pathOrValue !== 'string') {
        this.assert(utils.eql(body, pathOrValue), `expected response body json to equal ${JSON.stringify(pathOrValue)} but got ${preview(JSON.stringify(body))}`, 'expected response body json to not equal the given value');
        return;
      }

      const actual = readPath(body, pathOrValue);
      if (arguments.length === 1) {
        this.assert(actual !== undefined, `expected ${preview(JSON.stringify(body))} in response to contain property '${pathOrValue}'`, `expected response to not contain property '${pathOrValue}'`);
        return;
      }
      this.assert(utils.eql(actual, expected), `expected response body json at "${pathOrValue}" to equal ${JSON.stringify(expected)} but got ${JSON.stringify(actual)}`, `expected response body json at "${pathOrValue}" to not equal ${JSON.stringify(expected)}`);
    });

    /** Validates the JSON body (or, with expect(value), any value) against a JSON schema. */
    Assertion.addMethod('jsonSchema', function (this: any, schema: unknown, options?: Record<string, unknown>) {
      const target = this._obj;
      let data = target;
      if (target && typeof target.json === 'function' && typeof target.code === 'number') {
        try {
          data = target.json();
        } catch {
          this.assert(false, 'expected response body to be a valid json', 'expected response body not to be a valid json');
          return;
        }
      }

      const Ajv = loadAjv();
      const ajv = new Ajv({ allErrors: true, strict: false, logger: false, ...(options ?? {}) });
      const valid = ajv.validate(schema, data);
      const details = valid ? '' : ajv.errorsText(ajv.errors, { dataVar: 'data' });
      this.assert(valid, `expected data to satisfy schema but found following errors: \n${details}`, 'expected data to not satisfy schema');
    });

    const comparison = (property: 'responseTime' | 'responseSize', label: string) => {
      Assertion.addChainableMethod(property, function (this: any, expected?: number) {
        if (expected !== undefined) {
          // By now the assertion's subject is the number itself (see below).
          const actual = this._obj;
          this.assert(actual === expected, `expected response to have ${label} ${expected} but got ${actual}`, `expected response to not have ${label} ${expected}`);
        }
      }, function (this: any) {
        // Allows fer.response.to.have.responseTime.below(200): continue with the number.
        utils.flag(this, 'object', response(this)[property]);
      });
    };
    comparison('responseTime', 'a response time of');
    comparison('responseSize', 'a response size of');
  };
}

function preview(text: string): string {
  const value = String(text ?? '');
  return value.length > 200 ? `${value.slice(0, 200)}...` : value;
}
