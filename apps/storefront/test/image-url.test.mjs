import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardImage } from '../lib/image-url.ts';

test('Apple artwork is requested at card size as WebP; other images stay as they are', () => {
  const base = 'https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/1e/f6/c1/x/AppIcon-1x.png';
  assert.equal(cardImage(base + '/1024x1024wd.png'), base + '/400x400bb.webp');
  assert.equal(cardImage(base + '/1200x630wa.png'), base + '/400x400bb.webp');
  assert.equal(cardImage(base + '/512x512bb.jpg'), base + '/400x400bb.webp');
  const other = 'https://gamesdrop.io/uploads/logo.svg';
  assert.equal(cardImage(other), other);
  assert.equal(cardImage('/art/brand/g-x.svg'), '/art/brand/g-x.svg');
});
