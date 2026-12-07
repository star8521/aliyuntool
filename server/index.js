'use strict';

const path = require('node:path');
const express = require('express');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');

const aliyun = require('./aliyun');
const mock = require('./mock');
const auth = require('./auth');
const { AppError, badRequest, fromAliyunError, scrub } = require('./errors');

const api = process.env.MOCK_MODE === 'true' ? mock : aliyun;
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '0.0.0.0';

const app = express();
app.set('trust proxy', process.env.TRUST_PROXY || 1);
app.disable('x-powered-by');
app.use(helmet({
  crossOriginOpenerPolicy: { policy: 'same-origin' },
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      // HTTP 部署时不能让浏览器把同源请求升级成 HTTPS
      'upgrade-insecure-requests': null,
      "style-src": ["'self'", "'unsafe-inline'"],
      "style-src-attr": ["'unsafe-inline'"],
    },
  },
}));
app.use(express.json({ limit: '32kb' }));
app.use(cookieParser());

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: { code: 'TooManyRequests', message: '登录尝试过于频繁，请稍后再试' } },
});
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 180,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

const wrap = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const secretsOf = (req) => req.session ? [req.session.accessKeyId, req.session.accessKeySecret] : [];

// 写操作与详情操作需要具体地域；"全部地域"视图下由前端传入资源所属地域
function regionOf(req) {
  const candidate = (req.body && req.body.regionId) ||
    (req.query && req.query.regionId) ||
    req.session.regionId || api.DEFAULT_REGION;
  if (candidate === 'all') {
    throw badRequest('当前为全部地域视图，请指定资源所属地域后再操作', 'RegionRequired');
  }
  return text(candidate, '地域', { max: 64 });
}

function requireClientHeader(req, _res, next) {
  if (req.get('x-requested-with') !== 'XMLHttpRequest') {
    return next(badRequest('请求缺少 X-Requested-With 头', 'InvalidRequest'));
  }
  next();
}

function text(value, label, options = {}) {
  const { required = true, max = 512, min = 1, defaultValue } = options;
  if (value === undefined || value === null || value === '') {
    if (required) throw badRequest(`请填写${label}`);
    return defaultValue || '';
  }
  if (typeof value !== 'string') throw badRequest(`${label}格式不正确`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw badRequest(`${label}长度需在 ${min} 到 ${max} 个字符之间`);
  }
  return trimmed;
}

function validateRule(body) {
  const direction = body.direction;
  if (!['ingress', 'egress'].includes(direction)) throw badRequest('规则方向只能是 ingress 或 egress');
  const ipProtocol = String(body.ipProtocol || 'tcp').toLowerCase();
  if (!['tcp', 'udp', 'icmp', 'gre', 'all'].includes(ipProtocol)) throw badRequest('不支持的协议类型');
  let portRange = text(body.portRange, '端口范围', { required: false, max: 64, defaultValue: '-1/-1' });
  if (!/^(-1|-1\/-1|\d{1,5}\/\d{1,5})$/.test(portRange)) throw badRequest('端口范围格式应为 80/80 或 8000/8080');
  if (portRange === '-1') portRange = '-1/-1';
  // 阿里云要求：TCP/UDP 必须给出具体端口范围，ALL/ICMP/GRE 必须是 -1/-1
  if (['tcp', 'udp'].includes(ipProtocol) && portRange === '-1/-1') {
    throw badRequest('TCP/UDP 规则必须指定端口范围，例如 80/80 或 8000/8080');
  }
  if (['all', 'icmp', 'gre'].includes(ipProtocol) && portRange !== '-1/-1') {
    throw badRequest(`${ipProtocol.toUpperCase()} 协议的端口范围只能是 -1/-1`);
  }
  if (portRange !== '-1/-1') {
    const parts = portRange.split('/').map(Number);
    if (parts.some((p) => p < 1 || p > 65535) || parts[0] > parts[1]) throw badRequest('端口范围需在 1 到 65535 之间');
  }
  const policy = String(body.policy || 'accept').toLowerCase();
  if (!['accept', 'drop'].includes(policy)) throw badRequest('策略只能是 accept 或 drop');
  const priority = Number(body.priority ?? 1);
  if (!Number.isInteger(priority) || priority < 1 || priority > 100) throw badRequest('优先级需为 1 到 100 的整数');

  const targetType = body.targetType || 'cidr';
  if (!['cidr', 'ipv6', 'group', 'prefix'].includes(targetType)) throw badRequest('授权对象类型不支持');
  const result = {
    direction, ipProtocol, portRange, policy, priority, targetType,
    description: text(body.description, '规则描述', { required: false, max: 512 }),
    nicType: ['internet', 'intranet'].includes(body.nicType) ? body.nicType : '',
  };
  if (targetType === 'group') {
    result.groupId = text(body.groupId, '源/目标安全组 ID', { max: 64 });
  } else if (targetType === 'prefix') {
    result.prefixListId = text(body.prefixListId, '前缀列表 ID', { max: 64 });
  } else {
    const cidr = text(body.cidr, '授权对象', { max: 128 });
    if (targetType === 'cidr' && !/^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/.test(cidr)) {
      throw badRequest('请输入合法的 IPv4 地址或 CIDR 网段');
    }
    if (targetType === 'ipv6' && !cidr.includes(':')) throw badRequest('请输入合法的 IPv6 地址或网段');
    result.cidr = cidr;
  }
  return result;
}

app.get('/api/config', (_req, res) => {
  res.json({
    appName: '阿里云安全组管理',
    version: '1.0.0',
    defaultRegion: api.DEFAULT_REGION,
    mockMode: process.env.MOCK_MODE === 'true',
    ttlHours: auth.ttlHours,
  });
});

app.post('/api/login', loginLimiter, wrap(async (req, res) => {
  const accessKeyId = text(req.body?.accessKeyId, 'AccessKey ID', { max: 256 });
  const accessKeySecret = text(req.body?.accessKeySecret, 'AccessKey Secret', { max: 256 });
  const regionId = text(req.body?.regionId, '地域', { required: false, max: 64, defaultValue: api.DEFAULT_REGION });
  const credentials = { accessKeyId, accessKeySecret, regionId };

  try {
    await api.verify(credentials);
  } catch (err) {
    throw fromAliyunError(err, [accessKeyId, accessKeySecret]);
  }

  const session = auth.createSession(req, res, credentials);
  let regions;
  try {
    regions = await api.listRegions(credentials);
  } catch {
    regions = [{ id: regionId, name: regionId }];
  }
  res.json({
    regionId: session.regionId,
    maskedAccessKeyId: auth.maskAccessKey(accessKeyId),
    loginAt: session.loginAt,
    regions,
  });
}));

app.post('/api/logout', (req, res) => {
  auth.clearSession(req, res);
  res.json({ ok: true });
});

app.use('/api', auth.requireAuth, apiLimiter, requireClientHeader);
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.get('/api/session', (req, res) => {
  res.json({
    regionId: regionOf(req),
    maskedAccessKeyId: auth.maskAccessKey(req.session.accessKeyId),
    loginAt: req.session.loginAt,
  });
});

app.get('/api/regions', wrap(async (req, res) => {
  try {
    res.json({ list: await api.listRegions(req.session) });
  } catch (err) {
    throw fromAliyunError(err, secretsOf(req));
  }
}));

app.post('/api/region', wrap(async (req, res) => {
  const regionId = text(req.body?.regionId, '地域', { max: 64 });
  if (regionId !== 'all') {
    try {
      await api.verify({ ...req.session, regionId });
    } catch (err) {
      throw fromAliyunError(err, secretsOf(req));
    }
  }
  auth.createSession(req, res, { ...req.session, regionId });
  res.json({ ok: true, regionId });
}));

app.get('/api/security-groups', wrap(async (req, res) => {
  const params = {
    regionId: text(req.query.regionId, '地域', { required: false, max: 64, defaultValue: req.session.regionId || api.DEFAULT_REGION }),
    page: req.query.page,
    pageSize: req.query.pageSize,
    keyword: typeof req.query.keyword === 'string' ? req.query.keyword.slice(0, 64) : '',
    vpcId: typeof req.query.vpcId === 'string' ? req.query.vpcId.slice(0, 64) : '',
    networkType: req.query.networkType,
  };
  try {
    res.json(await api.listGroups(req.session, params));
  } catch (err) {
    throw fromAliyunError(err, secretsOf(req));
  }
}));

app.get('/api/security-groups/:id', wrap(async (req, res) => {
  try {
    res.json(await api.getGroup(req.session, {
      regionId: regionOf(req),
      securityGroupId: req.params.id,
    }));
  } catch (err) {
    throw fromAliyunError(err, secretsOf(req));
  }
}));

app.get('/api/security-groups/:id/references', wrap(async (req, res) => {
  try {
    res.json({ list: await api.getReferences(req.session, {
      regionId: regionOf(req),
      securityGroupId: req.params.id,
    }) });
  } catch (err) {
    throw fromAliyunError(err, secretsOf(req));
  }
}));

app.post('/api/security-groups', wrap(async (req, res) => {
  const params = {
    regionId: regionOf(req),
    name: text(req.body?.name, '安全组名称', { min: 2, max: 128 }),
    description: text(req.body?.description, '描述', { required: false, max: 512 }),
    vpcId: text(req.body?.vpcId, 'VPC ID', { required: false, max: 64 }),
    type: ['normal', 'enterprise'].includes(req.body?.type) ? req.body.type : 'normal',
  };
  try {
    res.status(201).json(await api.createGroup(req.session, params));
  } catch (err) {
    throw fromAliyunError(err, secretsOf(req));
  }
}));

app.patch('/api/security-groups/:id', wrap(async (req, res) => {
  const params = {
    regionId: regionOf(req),
    securityGroupId: req.params.id,
    name: text(req.body?.name, '安全组名称', { min: 2, max: 128 }),
    description: text(req.body?.description, '描述', { required: false, max: 512 }),
  };
  try {
    res.json(await api.updateGroup(req.session, params));
  } catch (err) {
    throw fromAliyunError(err, secretsOf(req));
  }
}));

app.delete('/api/security-groups/:id', wrap(async (req, res) => {
  try {
    res.json(await api.deleteGroup(req.session, {
      regionId: regionOf(req),
      securityGroupId: req.params.id,
    }));
  } catch (err) {
    throw fromAliyunError(err, secretsOf(req));
  }
}));

app.post('/api/security-groups/:id/rules', wrap(async (req, res) => {
  const params = { ...validateRule(req.body || {}), regionId: regionOf(req), securityGroupId: req.params.id };
  try {
    res.status(201).json(await api.addRule(req.session, params));
  } catch (err) {
    throw fromAliyunError(err, secretsOf(req));
  }
}));

app.patch('/api/security-groups/:id/rules/:ruleId', wrap(async (req, res) => {
  const priority = Number(req.body?.priority ?? 1);
  if (!Number.isInteger(priority) || priority < 1 || priority > 100) throw badRequest('优先级需为 1 到 100 的整数');
  try {
    res.json(await api.updateRule(req.session, {
      regionId: regionOf(req),
      securityGroupId: req.params.id,
      ruleId: req.params.ruleId,
      priority,
      description: text(req.body?.description, '规则描述', { required: false, max: 512 }),
    }));
  } catch (err) {
    throw fromAliyunError(err, secretsOf(req));
  }
}));

app.delete('/api/security-groups/:id/rules/:ruleId', wrap(async (req, res) => {
  const direction = req.body?.direction;
  if (!['ingress', 'egress'].includes(direction)) throw badRequest('规则方向不正确');
  try {
    res.json(await api.deleteRule(req.session, {
      regionId: regionOf(req),
      securityGroupId: req.params.id,
      ruleId: req.params.ruleId,
      direction,
    }));
  } catch (err) {
    throw fromAliyunError(err, secretsOf(req));
  }
}));

app.use('/api', (_req, res) => {
  res.status(404).json({ error: { code: 'NotFound', message: '接口不存在' } });
});

app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html' }));

app.use((err, _req, res, _next) => {
  if (res.headersSent) return;
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: { code: 'PayloadTooLarge', message: '请求内容过大' } });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'InvalidJson', message: '请求 JSON 格式错误' } });
  }
  console.error('[unhandled]', scrub(err && err.stack ? err.stack : err));
  return res.status(500).json({ error: { code: 'InternalError', message: '服务内部错误' } });
});

app.listen(PORT, HOST, () => {
  console.log(`[aliyun-sg-manager] 已启动: http://${HOST}:${PORT}${process.env.MOCK_MODE === 'true' ? ' (MOCK_MODE)' : ''}`);
});
