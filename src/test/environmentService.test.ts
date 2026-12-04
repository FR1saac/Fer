import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { EnvironmentService, extractVariableNames } from '../services/EnvironmentService';

function createService() {
  const service = new EnvironmentService();
  service.setEnvironments([
    { id: 'dev', values: { baseUrl: 'https://dev.example.com', empty: '' } },
    { id: 'prod', values: { baseUrl: 'https://example.com' } }
  ]);
  service.setActiveEnvironment('dev');
  return service;
}

test('resolves variables from the active environment', () => {
  const service = createService();
  assert.equal(service.resolveVariables('{{baseUrl}}/users'), 'https://dev.example.com/users');
  service.setActiveEnvironment('prod');
  assert.equal(service.resolveVariables('{{baseUrl}}/users'), 'https://example.com/users');
});

test('ignores spaces inside the braces', () => {
  assert.equal(createService().resolveVariables('{{ baseUrl }}/x'), 'https://dev.example.com/x');
});

test('reports undefined variables and replaces them with an empty string', () => {
  const resolved = createService().resolve('{{baseUrl}}/{{missing}}/{{missing}}/{{other}}');
  assert.equal(resolved.text, 'https://dev.example.com///');
  assert.deepEqual(resolved.missing, ['missing', 'other']);
});

test('a variable defined as an empty string is not "missing"', () => {
  assert.deepEqual(createService().resolve('a{{empty}}b'), { text: 'ab', missing: [] });
});

test('setValue writes into the active environment and reports the change', () => {
  const service = createService();
  assert.equal(service.setValue('token', 'abc'), true);
  assert.equal(service.setValue('token', 'abc'), false, 'same value: nothing to save');
  assert.equal(service.getActiveEnvironment()?.values.token, 'abc');
  assert.equal(service.resolveVariables('{{token}}'), 'abc');
});

test('setValue stringifies non-string values', () => {
  const service = createService();
  service.setValue('count', 5);
  service.setValue('obj', { a: 1 });
  assert.equal(service.getValue('count'), '5');
  assert.equal(service.getValue('obj'), '{"a":1}');
});

test('values edited in the environment file win over what a script set earlier', () => {
  const service = createService();
  service.setValue('token', 'from-script');
  // The file is re-read from disk after the user edited it by hand.
  service.setEnvironments([{ id: 'dev', values: { token: 'edited-by-hand' } }]);
  assert.equal(service.getValue('token'), 'edited-by-hand');
});

test('without an environment, values live in memory for the session', () => {
  const service = new EnvironmentService();
  assert.equal(service.setValue('token', 'abc'), false);
  assert.equal(service.resolveVariables('{{token}}'), 'abc');
  assert.deepEqual(service.listVariables(), [{ name: 'token', value: 'abc', source: 'Runtime' }]);
  assert.equal(service.deleteValue('token'), false);
  assert.equal(service.getValue('token'), undefined);
});

test('deleteValue removes the variable from the environment', () => {
  const service = createService();
  assert.equal(service.deleteValue('baseUrl'), true);
  assert.equal(service.deleteValue('baseUrl'), false);
  assert.deepEqual(service.resolve('{{baseUrl}}').missing, ['baseUrl']);
});

test('extractVariableNames lists distinct trimmed names', () => {
  assert.deepEqual(extractVariableNames('{{a}} {{ b }} {{a}} {single} {{}}'), ['a', 'b']);
});
