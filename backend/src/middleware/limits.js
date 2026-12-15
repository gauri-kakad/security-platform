const rateLimit = require('express-rate-limit');
const env = require('../config/env');
const { sha, str } = require('../utils/http');

// Keyed per signed-in token where possible: a whole classroom often shares one public IP.
const byToken = req => (req.headers.authorization ? sha(req.headers.authorization).slice(0, 24) : req.ip);
const limiter = (windowMs, max, message, extra = {}) => rateLimit({
  windowMs, max, standardHeaders: true, legacyHeaders: false, message: { message },
  skip: () => env.rateLimitDisabled, validate: false, ...extra,
});

module.exports = {
  globalLimiter: limiter(15 * 60e3, 1500, 'Too many requests, please try again later.', { keyGenerator: byToken }),
  ipLimiter: limiter(15 * 60e3, 6000, 'Too many requests from this network.'),
  authLimiter: limiter(15 * 60e3, 20, 'Too many login attempts, please try again in 15 minutes.', {
    keyGenerator: req => `${req.ip}:${str(req.body?.email).toLowerCase()}`, skipSuccessfulRequests: true,
  }),
  verifyLimiter: limiter(60e3, 20, 'Too many verification attempts. Please wait a minute.', { keyGenerator: byToken }),
  joinLimiter: limiter(15 * 60e3, 30, 'Too many join attempts. Please wait.', { keyGenerator: byToken, skipSuccessfulRequests: true }),
};
