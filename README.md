# Fer

Fer is a VS Code extension for API workflows with request files under `.request` and environments under `.environments`.

examle for a request format:
```json
{
  "name": "balbal",
  "request": {
    "method": "POST",
    "url": "{{baseUrl}}/collections/shalev/objects",
    "headers": {
      "x-api-key": "{{apiKey}}",
      "Content-Type": "application/json"
    },
    "body": ""
  },
  "scripts": {
    "pre": "env.set('randomid', String(random.int(100000, 999999)));",
    "after": "assert.equal(response.status, 200, 'Expected status 200');\nconsole.log(response.status)"
  },
  "ignoreSsl": false
}
```

example for an enviroment format:
```json
{
  "id": "dev",
  "name": "Development",
  "values": {
    "baseUrl": "https://api.dev.example.com",
    "apiKey": "15032004",
    "randomid": "155555"
  }
}
```

## Script Examples!

### 1) Generate IDs and save it as enviroment variable

```js
env.set('randomid', String(random.int(100000, 999999)));
```

### 2) Check if status code is 200

```js
assert.equal(response.status, 200, 'Expected status 200');
```

### 3) Get stuff from  request body

```js
request.body = JSON.stringify(body);
print('signup email:', body.email);
```

### 4) Validate specific field 

```js
let data = response.body;
if (typeof data === 'string') {
	data = JSON.parse(data);
}

assert.equal(data.status, 'active', 'User must be active');
```
