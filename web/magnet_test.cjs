const assert = require('node:assert/strict');
const test = require('node:test');
const { safeURL, linkInfo } = require('./static/app.js');

const hashV1 = '0123456789abcdef0123456789abcdef01234567';
const hashBase32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const hashV2 = '1220' + 'b'.repeat(64);
const trackerOne = 'udp%3A%2F%2Ftracker.example%3A1337%2Fannounce';
const trackerTwo = 'https%3A%2F%2Ftracker.example%2Fannounce';
const fullMagnet = `magnet:?xt=urn:btih:${hashV1}&dn=Part%2BOne%26Two&tr=${trackerOne}&tr=${trackerTwo}&x.pe=peer.example%3A6881&xt=urn:btmh:${hashV2}`;

function assertFullParameters(magnet) {
  const query = new URL(magnet).searchParams;
  assert.equal(query.get('dn'), 'Part+One&Two');
  assert.deepEqual(query.getAll('tr'), [
    'udp://tracker.example:1337/announce',
    'https://tracker.example/announce',
  ]);
  assert.deepEqual(query.getAll('xt'), [`urn:btih:${hashV1}`, `urn:btmh:${hashV2}`]);
  assert.equal(query.get('x.pe'), 'peer.example:6881');
  for (const name of ['source', '__campaign', '__source']) {
    assert.equal(query.has(name), false, `outer ${name} must not enter the magnet`);
  }
}

test('hash-only v1 hex, v1 Base32 and v2 magnets are valid formats', () => {
  for (const topic of [
    `urn:btih:${hashV1}`,
    `urn:btih:${hashV1.toUpperCase()}`,
    `urn:btih:${hashBase32}`,
    `urn:btmh:${hashV2}`,
  ]) {
    const magnet = `magnet:?xt=${topic}`;
    assert.equal(safeURL(magnet), magnet, topic);
    assert.equal(linkInfo(magnet, 'magnet').href, magnet, topic);
  }
});

test('incomplete or malformed hashes cannot produce an open-magnet link', () => {
  for (const magnet of [
    'magnet:?xt=urn:btih:deadbeef',
    'magnet:?xt=urn:btih:' + 'g'.repeat(40),
    'magnet:?xt=urn:btih:' + 'A'.repeat(31) + '0',
    'magnet:?xt=urn:btmh:hello',
    'magnet:?xt=urn:btmh:1220' + 'a'.repeat(63),
    'magnet:?xt=urn:btmh:1220' + 'a'.repeat(65),
    'magnet:?xt=urn:btmh:1120' + 'a'.repeat(64),
    'magnet:?dn=Missing%20Hash&tr=' + trackerOne,
    `magnet:?xt=urn:btih:${hashV1}&dn=%zz`,
    `magnet://?xt=urn:btih:${hashV1}`,
    'magnet:incomplete',
  ]) {
    assert.equal(safeURL(magnet), '', magnet);
    assert.equal(linkInfo(magnet, 'magnet').href, '', magnet);
  }
});

test('direct magnets preserve repeated trackers, hybrid topics and metadata', () => {
  const result = safeURL(fullMagnet);
  assert.equal(result, fullMagnet);
  assertFullParameters(result);
  assert.equal(linkInfo(fullMagnet, 'magnet').href, fullMagnet);
  const topicLast = `magnet:?dn=Example&tr=${trackerOne}&xt=urn:btih:${hashV1}`;
  assert.equal(safeURL(topicLast), topicLast);
});

test('HTML separators normalize consistently without decoding URL-encoded values', () => {
  const doubleEscaped = fullMagnet.replaceAll('&', '&amp;amp;');
  assert.equal(safeURL(`  ${doubleEscaped}  `), fullMagnet);
  assert.equal(linkInfo(doubleEscaped, 'magnet').href, fullMagnet);
  const encodedText = `magnet:?xt=urn:btih:${hashV1}&amp;dn=Literal%26amp%3BText`;
  assert.equal(safeURL(encodedText), `magnet:?xt=urn:btih:${hashV1}&dn=Literal%26amp%3BText`);
  assert.equal(new URL(safeURL(encodedText)).searchParams.get('dn'), 'Literal&amp;Text');
});

test('encoded PikPak imports retain the enclosed magnet and ignore outer tracker fields', () => {
  for (const host of ['toapp.mypikpak.com', 'toapp.mypikpak.net']) {
    const wrapper = `https://${host}/toapp?__add_url=${encodeURIComponent(fullMagnet)}&tr=https%3A%2F%2Fouter.example%2Fannounce&source=pptg&__campaign=fixture&__source=legacy`;
    const info = linkInfo(wrapper, 'pikpak');
    assert.equal(info.kind, 'import');
    assert.equal(info.magnet, fullMagnet);
    assertFullParameters(info.magnet);
  }
});

test('unencoded PikPak imports recover magnet fields without losing original value encoding', () => {
  const topicLast = `magnet:?dn=Part%2BOne%26Two&tr=${trackerOne}&xt=urn:btih:${hashV1}&x.pe=peer.example%3A6881&tr=${trackerTwo}&xt=urn:btmh:${hashV2}`;
  for (const magnet of [fullMagnet, topicLast]) {
    const wrapper = `https://toapp.mypikpak.com/toapp?__source=legacy&__add_url=${magnet}&source=pptg&__campaign=fixture`;
    for (const value of [wrapper, wrapper.replaceAll('&', '&amp;')]) {
      const info = linkInfo(value, 'pikpak');
      assert.equal(info.kind, 'import');
      assert.equal(info.magnet, magnet);
      assertFullParameters(info.magnet);
    }
  }
});

test('PikPak application entries and unrelated hosts do not invent a magnet', () => {
  assert.equal(linkInfo('https://toapp.mypikpak.com/toapp?__source=fixture', 'pikpak').magnet, '');
  assert.equal(linkInfo('https://toapp.mypikpak.com/toapp?__add_url=magnet:?xt=urn:btih:short', 'pikpak').magnet, '');
  assert.equal(linkInfo(`https://toapp.mypikpak.com.example/toapp?__add_url=${encodeURIComponent(fullMagnet)}`, 'pikpak').magnet, '');
  for (const url of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>']) {
    assert.equal(safeURL(url), '');
  }
});
