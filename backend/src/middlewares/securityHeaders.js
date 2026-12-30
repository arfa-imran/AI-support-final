const securityHeaders = (req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Permitted-Cross-Domain-Policies', 'none');
  res.set('X-DNS-Prefetch-Control', 'off');
  next();
};

module.exports = securityHeaders;
