import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';

const root = new URL('../src/i18n/messages/', import.meta.url);
const domains = async locale => (await readdir(new URL(locale + '/', root))).filter(file => file.endsWith('.ts')).sort();
const load = async (locale, file) => (await import(new URL(locale + '/' + file, root))).default;
const parameters = value => [...new Set([...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]))].sort();

const files = await domains('zh-CN');
assert.deepEqual(await domains('en'), files, 'English and Chinese domains differ');
for (const file of files) {
  const [chinese, english] = await Promise.all([load('zh-CN', file), load('en', file)]);
  assert.deepEqual(Object.keys(english).sort(), Object.keys(chinese).sort(), file);
  for (const [key, value] of Object.entries(chinese)) {
    assert.ok(value.trim() && english[key].trim(), 'Empty translation: ' + key);
    assert.deepEqual(parameters(english[key]), parameters(value), 'Placeholder mismatch: ' + key);
  }
}
