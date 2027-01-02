// Live tracking through the 17TRACK Tracking API v2.4.
const API = 'https://api.17track.net/track/v2.4';
const CARRIER_LIST = 'https://res.17track.net/asset/carrier/info/apicarrier.all.json';

let carriers = null;
const loadCarriers = async () => {
  if (carriers) return carriers;
  const response = await fetch(CARRIER_LIST, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Carrier list failed (${response.status})`);
  carriers = await response.json();
  return carriers;
};

const sameHost = (url, host) => {
  try {
    const own = new URL(url).hostname.replace(/^www\./, '');
    return host === own || host.endsWith(`.${own}`);
  } catch {
    return false;
  }
};

// Returns a 17TRACK carrier entry for the courier (or link host), or null.
const findCarrier = async ({ courier, host }) => {
  const list = await loadCarriers();
  if (courier) return list.find((c) => courier.match.test(c._name)) || null;
  if (host) return list.find((c) => sameHost(c._url, host)) || null;
  return null;
};

const call = async (path, body) => {
  const response = await fetch(`${API}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', '17token': process.env.TRACK17_API_KEY },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const data = await response.json();
  if (!response.ok || data.code !== 0) throw new Error(`17TRACK ${path} failed (${response.status}, code ${data.code})`);
  return data.data;
};

const ALREADY_REGISTERED = -18019901;

// Registers the number (uses one quota the first time), then reads its status.
const track = async (number, carrierCode, { attempts = 3, waitMs = 3000 } = {}) => {
  const item = carrierCode ? { number, carrier: carrierCode } : { number };
  const registered = await call('register', [item]);
  const rejected = registered.rejected?.[0]?.error;
  if (rejected && rejected.code !== ALREADY_REGISTERED) return { state: 'rejected', reason: rejected.message };

  for (let i = 0; i < attempts; i += 1) {
    const result = await call('gettrackinfo', [item]);
    const accepted = result.accepted?.[0];
    const info = accepted?.track_info;
    const status = info?.latest_status?.status;
    if (status && status !== 'NotFound') {
      const events = (info.tracking?.providers || []).flatMap((p) => p.events || []);
      return { state: 'found', status, carrier: accepted.carrier, latest: info.latest_event, events };
    }
    if (i < attempts - 1) await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  return { state: 'pending' };
};

module.exports = { loadCarriers, findCarrier, track };
