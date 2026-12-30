const mongoose = require('mongoose');

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 10;
const MAX_PAGE = 10000;
const MAX_LIMIT = 100;
const MAX_SEARCH_LENGTH = 100;
const MAX_DATE_RANGE_DAYS = 366;

const isPlainQueryObject = (value) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

const rejectUnknownQueryParams = (query, allowedParams) => {
  if (!isPlainQueryObject(query)) {
    return { error: 'Query parameters must be a plain object' };
  }
  const unsupported = Object.keys(query).find((key) => !allowedParams.has(key));
  return unsupported
    ? { error: 'Unsupported query parameter' }
    : { value: query };
};

const parseInteger = (value, field, minimum, maximum) => {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    return { error: `${field} must be an integer between ${minimum} and ${maximum}` };
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    return { error: `${field} must be an integer between ${minimum} and ${maximum}` };
  }
  return { value: parsed };
};

const parsePageLimit = (
  query,
  { defaultPage = DEFAULT_PAGE, defaultLimit = DEFAULT_LIMIT, maxLimit = MAX_LIMIT } = {}
) => {
  const page =
    query.page === undefined
      ? { value: defaultPage }
      : parseInteger(query.page, 'page', 1, MAX_PAGE);
  if (page.error) return page;

  const limit =
    query.limit === undefined
      ? { value: defaultLimit }
      : parseInteger(query.limit, 'limit', 1, maxLimit);
  if (limit.error) return limit;

  const skip = (page.value - 1) * limit.value;
  if (!Number.isSafeInteger(skip)) {
    return { error: 'Requested page is too large' };
  }

  return { value: { page: page.value, limit: limit.value, skip } };
};

const parsePagination = (
  query,
  {
    sortFields,
    defaultSort = '-createdAt',
    defaultLimit = DEFAULT_LIMIT,
    maxLimit = MAX_LIMIT,
  }
) => {
  const pageLimit = parsePageLimit(query, { defaultLimit, maxLimit });
  if (pageLimit.error) return pageLimit;

  let sort = defaultSort;
  if (query.sort !== undefined) {
    if (typeof query.sort !== 'string' || !/^-?[A-Za-z][A-Za-z0-9]*$/.test(query.sort)) {
      return { error: 'sort must be a single allowlisted field, optionally prefixed with "-"' };
    }
    sort = query.sort;
  }

  const descending = sort.startsWith('-');
  const field = descending ? sort.slice(1) : sort;
  if (!sortFields.has(field)) {
    return { error: `sort field must be one of: ${Array.from(sortFields).join(', ')}` };
  }
  const direction = descending ? -1 : 1;
  const sortObject = { [field]: direction };
  if (field !== '_id') sortObject._id = direction;

  return {
    value: {
      ...pageLimit.value,
      sort: sortObject,
    },
  };
};

const createPaginationMeta = (page, limit, total) => {
  const totalPages = Math.ceil(total / limit);
  return {
    page,
    limit,
    total,
    totalPages,
    hasPreviousPage: page > 1 && totalPages > 0,
    hasNextPage: page < totalPages,
  };
};

const parseEnumFilter = (value, field, allowedValues) => {
  if (value === undefined || value === '') return { value: null };
  if (typeof value !== 'string' || !allowedValues.includes(value.trim())) {
    return {
      error: `Invalid ${field} filter. Allowed values: ${allowedValues.join(', ')}`,
    };
  }
  return { value: value.trim() };
};

const parseObjectIdFilter = (value, field) => {
  if (value === undefined || value === '') return { value: null };
  if (
    typeof value !== 'string' ||
    !/^[0-9a-fA-F]{24}$/.test(value) ||
    !mongoose.Types.ObjectId.isValid(value)
  ) {
    return { error: `${field} must be a valid ObjectId` };
  }
  return { value: new mongoose.Types.ObjectId(value) };
};

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const parseSearch = (value, field = 'search') => {
  if (value === undefined || value === '') return { value: null };
  if (typeof value !== 'string') {
    return { error: `${field} must be a string` };
  }
  const normalized = value.trim();
  if (!normalized) return { value: null };
  if (normalized.length > MAX_SEARCH_LENGTH || /[\u0000-\u001f\u007f]/.test(normalized)) {
    return { error: `${field} must be at most ${MAX_SEARCH_LENGTH} printable characters` };
  }
  return { value: new RegExp(escapeRegex(normalized), 'i') };
};

const parseAmountFilter = (value, field) => {
  if (value === undefined || value === '') return { value: null };
  if (typeof value !== 'string' || !/^\d+(?:\.\d{1,2})?$/.test(value)) {
    return { error: `${field} must be a non-negative amount with up to 2 decimal places` };
  }
  const amount = Number(value);
  if (!Number.isFinite(amount)) {
    return { error: `${field} must be a finite amount` };
  }
  return { value: amount };
};

const parseDate = (value, field, endOfDay = false) => {
  if (typeof value !== 'string') {
    return { error: `${field} must be an ISO-8601 date or datetime` };
  }

  const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const isDateTime =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value
    );
  if (!isDateOnly && !isDateTime) {
    return { error: `${field} must be an ISO-8601 date or datetime` };
  }

  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) {
    return { error: `${field} must be a valid date` };
  }
  if (isDateOnly && parsed.toISOString().slice(0, 10) !== value) {
    return { error: `${field} must be a valid calendar date` };
  }
  if (isDateOnly && endOfDay) parsed.setUTCHours(23, 59, 59, 999);
  return { value: parsed };
};

const parseDateRange = (query, { fromKey = 'from', toKey = 'to' } = {}) => {
  if ((query[fromKey] === undefined) !== (query[toKey] === undefined)) {
    return { error: `${fromKey} and ${toKey} must be provided together` };
  }
  const from =
    query[fromKey] === undefined
      ? { value: null }
      : parseDate(query[fromKey], fromKey);
  if (from.error) return from;
  const to =
    query[toKey] === undefined
      ? { value: null }
      : parseDate(query[toKey], toKey, true);
  if (to.error) return to;

  if (from.value && to.value && from.value > to.value) {
    return { error: `${fromKey} must be earlier than or equal to ${toKey}` };
  }
  if (
    from.value &&
    to.value &&
    to.value.getTime() - from.value.getTime() > MAX_DATE_RANGE_DAYS * 24 * 60 * 60 * 1000
  ) {
    return { error: `Date range cannot exceed ${MAX_DATE_RANGE_DAYS} days` };
  }

  const value = {};
  if (from.value || to.value) {
    value.createdAt = {};
    if (from.value) value.createdAt.$gte = from.value;
    if (to.value) value.createdAt.$lte = to.value;
  }
  return { value };
};

const parseAmountRange = (query, minimumKey, maximumKey) => {
  const minimum = parseAmountFilter(query[minimumKey], minimumKey);
  if (minimum.error) return minimum;
  const maximum = parseAmountFilter(query[maximumKey], maximumKey);
  if (maximum.error) return maximum;
  if (
    minimum.value !== null &&
    maximum.value !== null &&
    minimum.value > maximum.value
  ) {
    return { error: `${minimumKey} must be less than or equal to ${maximumKey}` };
  }

  const value = {};
  if (minimum.value !== null) value.$gte = minimum.value;
  if (maximum.value !== null) value.$lte = maximum.value;
  return { value: Object.keys(value).length ? value : null };
};

module.exports = {
  DEFAULT_PAGE,
  DEFAULT_LIMIT,
  MAX_PAGE,
  MAX_LIMIT,
  MAX_SEARCH_LENGTH,
  MAX_DATE_RANGE_DAYS,
  rejectUnknownQueryParams,
  parsePageLimit,
  parsePagination,
  createPaginationMeta,
  parseEnumFilter,
  parseObjectIdFilter,
  parseSearch,
  parseDateRange,
  parseAmountRange,
};
