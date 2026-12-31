// Hides card numbers and passwords before text is saved to the database.
const CARD = /\b[3-6](?:[ -]?\d){12,18}\b/g;
const SECRET = /\b(password|passcode|pin|cvv)\b(\s*(?:is\s+|:\s*|=\s*))\S+/gi;

// Luhn check: the test that real card numbers pass, so other long numbers are left alone.
const isCardNumber = (value) => {
  const digits = value.replace(/\D/g, '').split('').reverse().map(Number);
  const sum = digits.reduce((total, d, i) => total + (i % 2 ? (d * 2 > 9 ? d * 2 - 9 : d * 2) : d), 0);
  return sum % 10 === 0;
};

const maskSensitive = (text) =>
  typeof text === 'string'
    ? text
        .replace(CARD, (match) => (isCardNumber(match) ? '[card number hidden]' : match))
        .replace(SECRET, '$1$2[hidden]')
    : text;

module.exports = maskSensitive;
