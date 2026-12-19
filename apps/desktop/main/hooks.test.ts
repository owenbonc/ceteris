import { expect, test } from 'vitest';
import { testHooks } from './hooks';
import { LATEST } from './update';

const env = { CETERIS_USER_DATA: '/tmp/data', CETERIS_REQUEST_LOG: '/tmp/requests.log', CETERIS_UPDATE_FEED: 'http://127.0.0.1:1/feed', CETERIS_INACTIVE: '1' };

test('without --test-hooks every harness variable is ignored and the check asks the real feed', () => {
  expect(testHooks(false, env)).toEqual({ userData: undefined, requestLog: undefined, feed: LATEST, inactive: false });
});

test('under --test-hooks the variables redirect the data folder, the request log and the feed, and keep windows inactive', () => {
  expect(testHooks(true, env)).toEqual({ userData: '/tmp/data', requestLog: '/tmp/requests.log', feed: 'http://127.0.0.1:1/feed', inactive: true });
});

test('under --test-hooks windows activate as usual unless CETERIS_INACTIVE is set', () => {
  expect(testHooks(true, {}).inactive).toBe(false);
  expect(testHooks(true, { CETERIS_INACTIVE: '' }).inactive).toBe(false);
});

test('under --test-hooks with no feed, or an empty one, there is no update check', () => {
  expect(testHooks(true, {}).feed).toBeNull();
  expect(testHooks(true, { CETERIS_UPDATE_FEED: '' }).feed).toBeNull();
});
