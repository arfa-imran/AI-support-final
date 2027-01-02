// Reads a chat message and finds: a tracking link, a tracking number, or a store link.
const COURIERS = [
  // name, domains, words a customer may type, pattern to find it in the 17TRACK carrier list
  ['TCS', ['tcsexpress.com', 'tcscourier.com'], /\btcs\b/i, /^tcs$/i],
  ['Leopards', ['leopardscourier.com'], /\b(leopards?|lcs)\b/i, /leopards courier/i],
  ['PostEx', ['postex.pk'], /\bpostex\b|\bcall ?courier\b/i, /^postex/i],
  ['Trax', ['trax.pk', 'sonic.pk'], /\btrax\b/i, /^trax( logistics)?$/i],
  ['DEX (Daraz)', ['dex.com.pk'], /\bdex\b/i, /^(pk[ -]?dex|dex[ -]?pk|daraz express)/i],
  ['M&P', ['mulphilog.com'], /\bm ?& ?p\b/i, /^m&p courier$/i],
  ['BlueEx', ['blue-ex.com'], /\bblue ?ex\b/i, /^blueex$/i],
  ['Pakistan Post', ['pakpost.gov.pk', 'ep.gov.pk'], /\bpakistan post\b/i, /^pakistan post$/i],
  ['Daewoo FastEx', ['fastex.pk'], /\b(daewoo|fastex)\b/i, /daewoo fastex/i],
  ['Swyft', ['swyftlogistics.com'], /\bswyft\b/i, /^swyft/i],
  ['DHL', ['dhl.com'], /\bdhl\b/i, /^dhl express$/i],
  ['FedEx', ['fedex.com'], /\bfedex\b/i, /^fedex$/i],
  ['UPS', ['ups.com'], /\bups tracking\b/i, /^ups$/i],
  ['Aramex', ['aramex.com'], /\baramex\b/i, /^aramex$/i],
].map(([name, domains, words, match]) => ({ name, domains, words, match }));

// Order pages of these stores need the buyer's login, so we ask for the courier tracking number.
const STORES = {
  'daraz.pk': 'Daraz', 'priceoye.pk': 'PriceOye', 'telemart.pk': 'Telemart', 'ishopping.pk': 'iShopping',
  'naheed.pk': 'Naheed', 'khaadi.com': 'Khaadi', 'sapphireonline.pk': 'Sapphire', 'gulahmedshop.com': 'Gul Ahmed',
  'outfitters.com.pk': 'Outfitters', 'limelight.pk': 'Limelight', 'junaidjamshed.com': 'J.', 'bata.com.pk': 'Bata',
  'aliexpress.com': 'AliExpress', 'amazon.com': 'Amazon', 'temu.com': 'Temu', 'shein.com': 'SHEIN',
  'ebay.com': 'eBay', 'alibaba.com': 'Alibaba', 'etsy.com': 'Etsy', 'walmart.com': 'Walmart',
};

const PARAMS = /^(tracking|track|tracking_?(number|no|id|code)|track_?(number|no|id)s?|trackingnumbers?|cn|cn_?(number|no)|consignment(_?(number|no))?|awb|tn|nums|trknbr|tracknum(ber)?s?)$/i;

const hostIs = (host, domain) => host === domain || host.endsWith(`.${domain}`);
const isNumber = (v) =>
  /^[A-Z0-9-]{8,40}$/i.test(v) && (v.match(/\d/g) || []).length >= 8 && !/^[a-f0-9]{24}$/i.test(v);

const isDex = (v) => /^PK-?[A-Z0-9-]{6,30}$/i.test(v) && (v.match(/\d/g) || []).length >= 4;

const numberFromUrl = (url, isCourier) => {
  const queries = [url.search.slice(1), url.hash.includes('?') ? url.hash.split('?')[1] : url.hash.slice(1)];
  for (const query of queries) {
    for (const [key, value] of new URLSearchParams(query)) {
      const first = value.split(',')[0].trim();
      if (PARAMS.test(key) && (isNumber(first) || isDex(first))) return first;
    }
  }
  if (!isCourier) return null;
  // Courier links often end in the number itself: /tracking/123456789012
  return url.pathname.split('/').reverse().find((p) => isNumber(p) || isDex(p)) || null;
};

const detect = (text = '') => {
  const link = text.match(/(?:https?:\/\/|www\.)[^\s<>"]+/i)?.[0]?.replace(/[.,)!?]+$/, '');
  if (link) {
    let url;
    try {
      url = new URL(link.startsWith('www.') ? `https://${link}` : link);
    } catch {
      return null;
    }
    const host = url.hostname.toLowerCase();
    const courier = COURIERS.find((c) => c.domains.some((d) => hostIs(host, d))) || null;
    const store = Object.entries(STORES).find(([d]) => hostIs(host, d))?.[1] || null;
    const number = numberFromUrl(url, Boolean(courier));
    if (number) return { type: 'number', number, courier, host };
    if (store) return { type: 'store', store };
    return { type: 'link', courier, host };
  }

  const courier = COURIERS.find((c) => c.words.test(text)) || null;
  const number = text.split(/[\s,:;#?!()]+/).map((w) => w.replace(/\.$/, '')).find((w) => isNumber(w) || isDex(w));
  if (!number) return null;
  const onlyNumber = text.trim().replace(/[.#]/g, '') === number;
  const asksTracking = /\b(track|tracking|parcel|courier|shipment|consignment|cn|kahan)\b/i.test(text);
  const phone = /^(03\d{9}|923\d{9})$/.test(number);
  if (courier || asksTracking || (onlyNumber && !phone)) return { type: 'number', number, courier, host: null };
  return null;
};

module.exports = { detect, COURIERS, STORES };
