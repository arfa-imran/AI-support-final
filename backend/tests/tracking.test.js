// Run: node --test tests/tracking.test.js  (no database or API key needed; network is faked)
const test = require('node:test');
const assert = require('node:assert');
const { detect } = require('../src/tracking/detect');
const { trackingReply } = require('../src/tracking');

test('reads numbers from links and text', () => {
  assert.equal(detect('https://www.tcsexpress.com/track/779412326902').number, '779412326902');
  assert.equal(detect('https://www.leopardscourier.com/tracking?cn=KI0646202929').courier.name, 'Leopards');
  assert.equal(detect('PostEx 12345678901234').courier.name, 'PostEx');
  assert.equal(detect('https://www.daraz.pk/order/view?id=123').store, 'Daraz');
});

test('ignores normal chat, phone numbers and internal order ids', () => {
  assert.equal(detect('Where is 66a1f0c2b3d4e5f6a7b8c9d0?'), null);
  assert.equal(detect('03001234567'), null);
  assert.equal(detect('I want a refund'), null);
});

test('builds a reply from 17TRACK data', async () => {
  process.env.TRACK17_API_KEY = 'test';
  global.fetch = async (url) => {
    const data = url.includes('apicarrier')
      ? [{ key: 100260, _name: 'TCS', _url: 'https://www.tcsexpress.com/' }]
      : url.endsWith('register')
        ? { code: 0, data: { accepted: [{}], rejected: [] } }
        : { code: 0, data: { accepted: [{ carrier: 100260, track_info: {
            latest_status: { status: 'InTransit' },
            latest_event: { time_iso: '2026-12-31T10:00:00+05:00', location: 'Lahore', description: 'Arrived at hub' },
          } }] } };
    return { ok: true, json: async () => data };
  };
  const reply = await trackingReply('TCS 779412326902');
  assert.match(reply, /Status: In transit/);
  assert.match(reply, /Lahore \| Arrived at hub/);
});
