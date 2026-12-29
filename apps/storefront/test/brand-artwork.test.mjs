import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardArtwork, gameArtwork } from '../lib/brand-artwork.ts';

test('curated images match exact brand keys and preserve existing artwork', () => {
  assert.ok(cardArtwork('ticketmaster').startsWith('https://'));
  assert.equal(cardArtwork('ticketmaster', '/art/intl-card.svg'), cardArtwork('ticketmaster'));
  assert.equal(cardArtwork('ticketmaster', '/art/sup-ticketmaster.svg'), '/art/sup-ticketmaster.svg');
  assert.equal(cardArtwork('unlisted-brand'), null);
  assert.equal(cardArtwork('toString'), null);
  assert.equal(cardArtwork('ticketmaster-unrelated'), null);
});

test('game artwork identifies the missing YoHo and Zenless products only', () => {
  assert.match(gameArtwork('YoHo: Group Voice Chat Room'), /mzstatic/);
  assert.match(gameArtwork('Zenless Zone Zero (Global)'), /hoyoverse/);
  assert.equal(gameArtwork('Not YoHo'), null);
  assert.equal(gameArtwork('Zenless Zone Zeroes'), null);
});
