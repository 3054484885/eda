import test from 'node:test';
import assert from 'node:assert/strict';
import {assertVisibleTreeLaunch, assertVisibleEditorUrl} from '../build/owned-ra6e2-visible-tree.cjs';

const runId = '12345678-1234-4123-8123-123456789abc';
const safe = {EDA_VIEW_RUN_ID: runId, EDA_VIEW_OPERATION: 'readback'};

test('native tree accepts standalone readback only', () => {
  assert.equal(assertVisibleTreeLaunch(safe), runId);
  for (const change of [
    {EDA_VIEW_RUN_ID: 'x'}, {EDA_VIEW_OPERATION: 'schematic-save-probe'},
    {EDA_VIEW_LIVE_EVENTS: '1'}, {EDA_VIEW_DOCUMENT_SOURCE: '1'},
    {EDA_VIEW_PROJECT_ARCHIVE: '1'}, {EDA_VIEW_IMPORT_NAME: 'RA6E2'},
  ]) assert.throws(() => assertVisibleTreeLaunch({...safe, ...change}), /standalone native project-tree/);
});

test('native tree window accepts the pinned editor origin and route only', () => {
  assert.doesNotThrow(() => assertVisibleEditorUrl('https://client/editor?project=example'));
  for (const url of ['http://client/editor', 'https://client.example/editor', 'https://client/library',
    'https://client/editor-other', 'https://person@client/editor'])
    assert.throws(() => assertVisibleEditorUrl(url), /Unexpected owned editor URL/);
});
