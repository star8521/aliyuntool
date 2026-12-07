'use strict';

const crypto = require('node:crypto');
const { AppError } = require('./errors');

const COOKIE_NAME = 'sg_session';

const configuredSecret = process.env.SESSION_SECRET;
if (!configuredSecret && process.env.NODE_ENV === 'production') {
  console.warn('[security] 未设置 SESSION_SECRET，本次启动将使用随机密钥；容器重启后需要重新登录。');
}
const masterKey = crypto
  .createHash('sha256')
  .update(configuredSecret || crypto.randomBytes(32).toString('hex'))
  .digest();

const ttlHours = Math.min(168, Math.max(1, Number(process.env.SESSION_TTL_HOURS) || 12));
const ttlMs = ttlHours * 60 * 60 * 1000;

function encrypt(payload) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((buf) => buf.toString('base64url')).join('.');
}

function decrypt(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const [iv, tag, body] = parts.map((part) => Buffer.from(part, 'base64url'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, iv);
    decipher.setAuthTag(tag);
    const data = JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8'));
    if (!data.accessKeyId || !data.accessKeySecret || !data.loginAt) return null;
    if (Date.now() - data.loginAt > ttlMs) return null;
    return data;
  } catch {
    return null;
  }
}

function isSecureRequest(req) {
  if (process.env.COOKIE_SECURE === 'false') return false;
  if (process.env.COOKIE_SECURE === 'true') return true;
  return Boolean(req && req.secure);
}

function cookieOptions(req) {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: isSecureRequest(req),
    maxAge: ttlMs,
    path: '/',
  };
}

function createSession(req, res, payload) {
  const session = {
    accessKeyId: payload.accessKeyId,
    accessKeySecret: payload.accessKeySecret,
    regionId: payload.regionId,
    loginAt: Date.now(),
  };
  res.cookie(COOKIE_NAME, encrypt(session), cookieOptions(req));
  return session;
}

function readSession(req) {
  return decrypt(req.cookies && req.cookies[COOKIE_NAME]);
}

function clearSession(req, res) {
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'strict',
    secure: isSecureRequest(req),
    path: '/',
  });
}

function requireAuth(req, _res, next) {
  const session = readSession(req);
  if (!session) {
    return next(new AppError(401, 'Unauthorized', '登录已失效，请用 AccessKey 重新登录'));
  }
  req.session = session;
  next();
}

function maskAccessKey(ak) {
  if (!ak || ak.length <= 8) return '****';
  return `${ak.slice(0, 4)}****${ak.slice(-4)}`;
}

module.exports = {
  COOKIE_NAME,
  ttlHours,
  createSession,
  readSession,
  clearSession,
  requireAuth,
  maskAccessKey,
};
