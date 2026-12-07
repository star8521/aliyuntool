'use strict';

const Ecs = require('@alicloud/ecs20140526');
const { Config } = require('@alicloud/openapi-client');
const { RuntimeOptions } = require('@darabonba/typescript');
const { badRequest } = require('./errors');

const Client = Ecs.default;
const runtime = new RuntimeOptions({ autoretry: true, maxAttempts: 2 });
const DEFAULT_REGION = process.env.DEFAULT_REGION || 'cn-hangzhou';

function makeClient(credentials, regionId) {
  const selected = regionId || credentials.regionId || DEFAULT_REGION;
  // "全部地域"是 UI 视图，不是合法 ECS 地域；SDK 需要真实地域来解析网关地址
  const resolved = selected === 'all' ? DEFAULT_REGION : selected;
  const options = {
    accessKeyId: credentials.accessKeyId,
    accessKeySecret: credentials.accessKeySecret,
    regionId: resolved,
    readTimeout: 20000,
    connectTimeout: 10000,
    userAgent: 'aliyun-sg-manager/1.0',
  };
  if (process.env.ECS_ENDPOINT) options.endpoint = process.env.ECS_ENDPOINT;
  return new Client(new Config(options));
}

// SDK 模型的 toMap() 会返回 PascalCase 的线上字段名；这里递归保留 camelCase 属性，
// 否则 body.regions / body.securityGroups 等读取会全部落空。
function plain(value) {
  if (!value) return {};
  if (typeof value.toMap !== 'function') return value;
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (Array.isArray(item)) {
      result[key] = item.map((entry) => plain(entry));
    } else if (item && typeof item === 'object') {
      result[key] = plain(item);
    } else {
      result[key] = item;
    }
  }
  return result;
}

async function call(client, method, RequestClass, params) {
  const response = await client[method](new RequestClass(params), runtime);
  return plain(response.body);
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  return value ? [value] : [];
}

function normalizeGroup(item, regionId) {
  return {
    id: item.securityGroupId,
    name: item.securityGroupName || '未命名安全组',
    description: item.description || '',
    vpcId: item.vpcId || '',
    networkType: item.vpcId ? 'vpc' : 'classic',
    type: item.securityGroupType || 'normal',
    ruleCount: item.ruleCount ?? null,
    creationTime: item.creationTime || '',
    regionId: item.regionId || regionId || '',
  };
}

function normalizeRule(rule, direction) {
  return {
    ruleId: rule.securityGroupRuleId || '',
    direction: rule.direction || direction,
    ipProtocol: rule.ipProtocol || 'all',
    portRange: rule.portRange || '-1/-1',
    sourcePortRange: rule.sourcePortRange || '',
    policy: rule.policy || 'Accept',
    priority: Number(rule.priority ?? 1),
    description: rule.description || '',
    sourceCidrIp: rule.sourceCidrIp || '',
    destCidrIp: rule.destCidrIp || '',
    ipv6SourceCidrIp: rule.ipv6SourceCidrIp || '',
    ipv6DestCidrIp: rule.ipv6DestCidrIp || '',
    sourceGroupId: rule.sourceGroupId || '',
    destGroupId: rule.destGroupId || '',
    sourcePrefixListId: rule.sourcePrefixListId || '',
    destPrefixListId: rule.destPrefixListId || '',
    nicType: rule.nicType || '',
    createTime: rule.createTime || '',
  };
}

function checkRegion(regionId) {
  if (!regionId || !/^[a-z]{2,}-[a-z0-9-]+$/.test(regionId)) {
    throw badRequest('请输入有效的地域 ID，例如 cn-hangzhou');
  }
  return regionId;
}

async function verify(credentials) {
  const regionId = checkRegion(credentials.regionId);
  const client = makeClient(credentials, regionId);
  await call(client, 'describeSecurityGroups', Ecs.DescribeSecurityGroupsRequest, {
    regionId,
    pageNumber: 1,
    pageSize: 1,
  });
  return { regionId };
}

async function listRegions(credentials) {
  const client = makeClient(credentials, credentials.regionId || DEFAULT_REGION);
  const body = await call(client, 'describeRegions', Ecs.DescribeRegionsRequest, {
    acceptLanguage: 'zh-CN',
  });
  return asArray(body.regions && body.regions.region).map((item) => ({
    id: item.regionId,
    name: item.localName || item.regionName || item.regionId,
  })).filter((item) => item.id).sort((a, b) => a.id.localeCompare(b.id));
}

function regionRequest(regionId, params, pageNumber, pageSize) {
  const request = { regionId, pageNumber, pageSize };
  if (params.keyword) request.securityGroupName = params.keyword;
  if (params.vpcId) request.vpcId = params.vpcId;
  if (params.networkType === 'vpc' || params.networkType === 'classic') request.networkType = params.networkType;
  return request;
}

async function listOnePage(credentials, regionId, params, pageNumber, pageSize) {
  const client = makeClient(credentials, regionId);
  const body = await call(client, 'describeSecurityGroups', Ecs.DescribeSecurityGroupsRequest,
    regionRequest(regionId, params, pageNumber, pageSize));
  return {
    list: asArray(body.securityGroups && body.securityGroups.securityGroup)
      .map((item) => normalizeGroup(item, regionId)),
    total: Number(body.totalCount || 0),
  };
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const position = index++;
      results[position] = await worker(items[position], position);
    }
  });
  await Promise.all(runners);
  return results;
}

// 账号级别视图：遍历账号可用地域，汇总所有安全组
async function listAllRegions(credentials, params) {
  const regions = await listRegions(credentials);
  const warnings = [];
  const perRegion = await mapWithConcurrency(regions, 5, async (region) => {
    try {
      const first = await listOnePage(credentials, region.id, params, 1, 100);
      const all = [...first.list];
      const maxPages = Math.min(20, Math.ceil(first.total / 100));
      if (maxPages > 1) {
        const rest = await mapWithConcurrency(
          Array.from({ length: maxPages - 1 }, (_, i) => i + 2), 5,
          (pageNumber) => listOnePage(credentials, region.id, params, pageNumber, 100),
        );
        rest.forEach((page) => all.push(...page.list));
      }
      return all;
    } catch (err) {
      warnings.push(`${region.id}: ${err && err.message ? err.message : '读取失败'}`);
      return [];
    }
  });
  const all = perRegion.flat().sort((a, b) => String(b.creationTime).localeCompare(String(a.creationTime)));
  const page = Math.max(1, Number(params.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(params.pageSize) || 20));
  return {
    list: all.slice((page - 1) * pageSize, page * pageSize),
    total: all.length,
    page,
    pageSize,
    warnings,
  };
}

async function listGroups(credentials, params) {
  if (params.regionId === 'all') return listAllRegions(credentials, params);
  const regionId = checkRegion(params.regionId);
  const pageSize = Math.min(100, Math.max(1, Number(params.pageSize) || 20));
  const pageNumber = Math.max(1, Number(params.page) || 1);
  const result = await listOnePage(credentials, regionId, params, pageNumber, pageSize);
  return { list: result.list, total: result.total, page: pageNumber, pageSize };
}

async function getGroup(credentials, params) {
  const regionId = checkRegion(params.regionId);
  const client = makeClient(credentials, regionId);
  const [detail, listBody] = await Promise.all([
    call(client, 'describeSecurityGroupAttribute', Ecs.DescribeSecurityGroupAttributeRequest, {
      regionId,
      securityGroupId: params.securityGroupId,
    }),
    call(client, 'describeSecurityGroups', Ecs.DescribeSecurityGroupsRequest, {
      regionId,
      securityGroupId: params.securityGroupId,
      pageNumber: 1,
      pageSize: 1,
    }),
  ]);

  const item = asArray(listBody.securityGroups && listBody.securityGroups.securityGroup)[0] || {};
  const group = normalizeGroup({ ...item, ...plain(detail) }, regionId);
  // DescribeSecurityGroupAttribute 不返回规则 ID 时仍需按方向分别查询
  const [ingress, egress] = await Promise.all(['ingress', 'egress'].map((direction) =>
    call(client, 'describeSecurityGroupAttribute', Ecs.DescribeSecurityGroupAttributeRequest, {
      regionId,
      securityGroupId: params.securityGroupId,
      direction,
    })));

  const rules = [
    ...asArray(ingress.permissions && ingress.permissions.permission).map((rule) => normalizeRule(rule, 'ingress')),
    ...asArray(egress.permissions && egress.permissions.permission).map((rule) => normalizeRule(rule, 'egress')),
  ];

  return {
    group,
    rules,
    innerAccessPolicy: detail.innerAccessPolicy || '',
    requestId: detail.requestId || '',
  };
}

async function createGroup(credentials, params) {
  const regionId = checkRegion(params.regionId);
  const client = makeClient(credentials, regionId);
  const request = {
    regionId,
    securityGroupName: params.name,
  };
  if (params.description) request.description = params.description;
  if (params.vpcId) request.vpcId = params.vpcId;
  if (params.type === 'enterprise') request.securityGroupType = 'enterprise';
  const body = await call(client, 'createSecurityGroup', Ecs.CreateSecurityGroupRequest, request);
  return { id: body.securityGroupId, requestId: body.requestId };
}

async function updateGroup(credentials, params) {
  const regionId = checkRegion(params.regionId);
  const client = makeClient(credentials, regionId);
  await call(client, 'modifySecurityGroupAttribute', Ecs.ModifySecurityGroupAttributeRequest, {
    regionId,
    securityGroupId: params.securityGroupId,
    securityGroupName: params.name,
    description: params.description || '',
  });
  return { ok: true };
}

async function deleteGroup(credentials, params) {
  const regionId = checkRegion(params.regionId);
  const client = makeClient(credentials, regionId);
  await call(client, 'deleteSecurityGroup', Ecs.DeleteSecurityGroupRequest, {
    regionId,
    securityGroupId: params.securityGroupId,
  });
  return { ok: true };
}

function ruleRequest(params) {
  const request = {
    ipProtocol: params.ipProtocol,
    portRange: params.portRange,
    policy: params.policy || 'accept',
    priority: Number(params.priority ?? 1),
    description: params.description || '',
  };
  const target = params.targetType || 'cidr';
  if (params.direction === 'ingress') {
    if (target === 'cidr') request.sourceCidrIp = params.cidr;
    else if (target === 'ipv6') request.ipv6SourceCidrIp = params.cidr;
    else if (target === 'group') request.sourceGroupId = params.groupId;
    else if (target === 'prefix') request.sourcePrefixListId = params.prefixListId;
  } else {
    if (target === 'cidr') request.destCidrIp = params.cidr;
    else if (target === 'ipv6') request.ipv6DestCidrIp = params.cidr;
    else if (target === 'group') request.destGroupId = params.groupId;
    else if (target === 'prefix') request.destPrefixListId = params.prefixListId;
  }
  if (params.sourcePortRange) request.sourcePortRange = params.sourcePortRange;
  if (params.nicType) request.nicType = params.nicType;
  return request;
}

async function addRule(credentials, params) {
  const regionId = checkRegion(params.regionId);
  const client = makeClient(credentials, regionId);
  const base = ruleRequest(params);
  base.regionId = regionId;
  base.securityGroupId = params.securityGroupId;

  if (params.direction === 'ingress') {
    await call(client, 'authorizeSecurityGroup', Ecs.AuthorizeSecurityGroupRequest, base);
  } else {
    await call(client, 'authorizeSecurityGroupEgress', Ecs.AuthorizeSecurityGroupEgressRequest, base);
  }
  return { ok: true };
}

async function deleteRule(credentials, params) {
  const regionId = checkRegion(params.regionId);
  const client = makeClient(credentials, regionId);
  const base = {
    regionId,
    securityGroupId: params.securityGroupId,
    securityGroupRuleId: params.ruleId,
  };
  if (params.direction === 'ingress') {
    await call(client, 'revokeSecurityGroup', Ecs.RevokeSecurityGroupRequest, base);
  } else {
    await call(client, 'revokeSecurityGroupEgress', Ecs.RevokeSecurityGroupEgressRequest, base);
  }
  return { ok: true };
}

async function updateRule(credentials, params) {
  const regionId = checkRegion(params.regionId);
  const client = makeClient(credentials, regionId);
  await call(client, 'modifySecurityGroupRule', Ecs.ModifySecurityGroupRuleRequest, {
    regionId,
    securityGroupId: params.securityGroupId,
    securityGroupRuleId: params.ruleId,
    description: params.description || '',
    priority: Number(params.priority ?? 1),
  });
  return { ok: true };
}

async function getReferences(credentials, params) {
  const regionId = checkRegion(params.regionId);
  const client = makeClient(credentials, regionId);
  const body = await call(client, 'describeSecurityGroupReferences', Ecs.DescribeSecurityGroupReferencesRequest, {
    regionId,
    // 该接口要求安全组 ID 数组（最多 10 个）
    securityGroupId: [params.securityGroupId],
  });
  return asArray(body.securityGroupReferences && body.securityGroupReferences.securityGroupReference)
    .map((item) => ({
      securityGroupId: item.securityGroupId,
      // 返回的是引用该安全组的其他安全组，而非实例 ID
      referencingGroups: asArray(item.referencingSecurityGroups && item.referencingSecurityGroups.referencingSecurityGroup)
        .map((ref) => ref.securityGroupId || ref.aliUid || '')
        .filter(Boolean),
    }));
}

module.exports = {
  DEFAULT_REGION,
  verify,
  listRegions,
  listGroups,
  getGroup,
  createGroup,
  updateGroup,
  deleteGroup,
  addRule,
  deleteRule,
  updateRule,
  getReferences,
};
