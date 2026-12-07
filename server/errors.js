'use strict';

class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function badRequest(message, code = 'InvalidParameter') {
  return new AppError(400, code, message);
}

function scrub(text, secrets = []) {
  let out = String(text == null ? '' : text);
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) {
      out = out.split(secret).join('***');
    }
  }
  // 阿里云错误里偶尔会回显完整的 AccessKey，做一次通用脱敏
  out = out.replace(/\b(LTAI|STS\.)[A-Za-z0-9]{12,}\b/g, '***');
  return out;
}

function fromAliyunError(err, secrets = []) {
  const code = err && (err.code || err.codeString || err.name) || 'AliyunError';
  const rawMessage = err && (err.message || err.data?.Message || err.data?.message) || '阿里云接口调用失败';
  const message = scrub(rawMessage, secrets);
  const requestId = err && (err.requestId || err.data?.RequestId) || undefined;

  let status = 502;
  if (/^InvalidAccessKeyId|^InvalidSecurityToken|^ExpiredToken|^SignatureDoesNotMatch|^MissingSecurityToken|^InvalidClientTokenId/.test(code)) {
    status = 401;
  } else if (['Forbidden', 'Forbidden.RAM', 'Forbidden.RiskControl', 'NoPermission', 'IllegalOperation'].includes(code) ||
    /permission|not authorized|unauthorized|denied/i.test(message)) {
    status = 403;
  } else if (/invalid|illegal|missing|not found|conflict|duplicate/i.test(code)) {
    status = 400;
  }

  return new AppError(status, code, message, requestId ? { requestId } : undefined);
}

module.exports = { AppError, badRequest, scrub, fromAliyunError };
