// Turns a customer message into a tracking reply. Returns null if it is not about tracking.
const { detect, STORES } = require('./detect');
const provider = require('./provider');

const STATUS = {
  InfoReceived: 'Booked, waiting for pickup',
  InTransit: 'In transit',
  OutForDelivery: 'Out for delivery',
  AvailableForPickup: 'Ready for pickup',
  Delivered: 'Delivered',
  DeliveryFailure: 'Delivery attempt failed',
  Exception: 'There is a problem with this parcel',
  Expired: 'Delayed: no delivery for a long time',
};

const line = (e) =>
  [e?.time_iso?.slice(0, 16).replace('T', ' '), e?.location, e?.description].filter(Boolean).join(' | ');

const trackingReply = async (text, options) => {
  const found = detect(text);
  if (!found) return null;

  if (found.type === 'store') {
    return `This is a ${found.store} link. Order pages need your login, so I cannot read them.\nOpen the order in ${found.store}, copy the courier tracking number and paste it here with the courier name, for example: "TCS 123456789012".`;
  }
  if (found.type === 'link') {
    // Not a courier link and no tracking number: leave it to the normal assistant.
    if (!found.courier) return null;
    return `This ${found.courier.name} link has no tracking number in it. Please paste the number itself.`;
  }

  const { number, courier, host } = found;
  const name = courier?.name || 'the courier';
  if (!process.env.TRACK17_API_KEY) {
    return `I found tracking number ${number}, but live tracking is not set up yet (TRACK17_API_KEY is missing).`;
  }

  try {
    const carrier = await provider.findCarrier({ courier, host });
    if (courier && !carrier) {
      return `I found ${courier.name} number ${number}, but live tracking for ${courier.name} is not available here. Please check https://${courier.domains[0]}`;
    }
    const result = await provider.track(number, carrier?.key, options);
    if (result.state === 'rejected') {
      return `I could not track ${number}: ${result.reason} Please add the courier name, for example "Leopards ${number}".`;
    }
    if (result.state === 'pending') {
      return `${number} is registered for tracking, but ${name} has not sent any update yet. Send the number again in a few minutes. Also check that the number and courier are correct.`;
    }
    const carrierName =
      carrier?._name || (await provider.loadCarriers()).find((c) => c.key === result.carrier)?._name || 'Unknown courier';
    await options?.onFound?.({
      number,
      carrierName,
      status: STATUS[result.status] || result.status,
      latest: line(result.latest),
    });
    const history = result.events.slice(0, 4).map((e) => `- ${line(e)}`).join('\n');
    return [
      `Tracking ${number} (${carrierName})`,
      `Status: ${STATUS[result.status] || result.status}`,
      result.latest && `Latest update: ${line(result.latest)}`,
      history && `History:\n${history}`,
    ].filter(Boolean).join('\n');
  } catch (error) {
    console.error('Tracking failed:', error.message);
    return `I could not reach the tracking service for ${number}. Please try again in a few minutes.`;
  }
};

const supported = async () => ({
  stores: Object.values(STORES),
  couriers: (await provider.loadCarriers()).map((c) => ({ name: c._name, country: c._country_iso })),
});

module.exports = { trackingReply, supported };
