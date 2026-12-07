'use strict';

// 仅用于本地演示/冒烟测试：MOCK_MODE=true 时启用，不调用阿里云接口。
const { badRequest } = require('./errors');

const DEFAULT_REGION = process.env.DEFAULT_REGION || 'cn-hangzhou';
const regions = [
  { id: 'cn-hangzhou', name: '华东1（杭州）' },
  { id: 'cn-shanghai', name: '华东2（上海）' },
  { id: 'cn-beijing', name: '华北2（北京）' },
  { id: 'cn-shenzhen', name: '华南1（深圳）' },
  { id: 'ap-southeast-1', name: '新加坡' },
];

let seq = 3;
let ruleSeq = 100;
const groups = [
  {
    id: 'sg-mock0001', name: 'web-servers', description: 'Web 服务器安全组',
    vpcId: 'vpc-mock0001', type: 'normal', creationTime: '2026-01-12T08:30:00Z',
    regionId: 'cn-hangzhou', innerAccessPolicy: 'Accept',
    rules: [
      { ruleId: 'sgr-1', direction: 'ingress', ipProtocol: 'tcp', portRange: '443/443', policy: 'Accept', priority: 1, description: 'HTTPS', sourceCidrIp: '0.0.0.0/0' },
      { ruleId: 'sgr-2', direction: 'ingress', ipProtocol: 'tcp', portRange: '22/22', policy: 'Accept', priority: 1, description: 'SSH 办公网', sourceCidrIp: '10.0.0.0/8' },
      { ruleId: 'sgr-3', direction: 'egress', ipProtocol: 'all', portRange: '-1/-1', policy: 'Accept', priority: 1, description: '允许所有出方向', destCidrIp: '0.0.0.0/0' },
    ],
  },
  {
    id: 'sg-mock0002', name: 'db-private', description: '数据库内网隔离',
    vpcId: 'vpc-mock0001', type: 'enterprise', creationTime: '2026-02-03T11:00:00Z',
    regionId: 'cn-hangzhou', innerAccessPolicy: 'Drop',
    rules: [
      { ruleId: 'sgr-4', direction: 'ingress', ipProtocol: 'tcp', portRange: '3306/3306', policy: 'Accept', priority: 1, description: 'MySQL', sourceGroupId: 'sg-mock0001' },
    ],
  },
  {
    id: 'sg-mock0003', name: 'bastion-host', description: '堡垒机',
    vpcId: '', type: 'normal', creationTime: '2026-03-21T16:45:00Z',
    regionId: 'cn-shanghai', innerAccessPolicy: 'Accept', rules: [],
  },
];

const clone = (value) => JSON.parse(JSON.stringify(value));
const find = (id) => {
  const group = groups.find((item) => item.id === id);
  if (!group) throw badRequest(`安全组 ${id} 不存在`, 'NotFound');
  return group;
};

async function verify() { return { regionId: DEFAULT_REGION }; }
async function listRegions() { return clone(regions); }

async function listGroups(_credentials, params) {
  const keyword = (params.keyword || '').toLowerCase();
  const list = groups
    .filter((g) => !params.regionId || params.regionId === 'all' || g.regionId === params.regionId)
    .filter((g) => !keyword || g.name.toLowerCase().includes(keyword) || g.id.toLowerCase().includes(keyword))
    .filter((g) => !params.vpcId || g.vpcId === params.vpcId)
    .map((g) => ({
      id: g.id, name: g.name, description: g.description, vpcId: g.vpcId,
      networkType: g.vpcId ? 'vpc' : 'classic', type: g.type,
      ruleCount: g.rules.length, creationTime: g.creationTime, regionId: g.regionId,
    }));
  const page = Number(params.page) || 1;
  const pageSize = Number(params.pageSize) || 20;
  return { list: list.slice((page - 1) * pageSize, page * pageSize), total: list.length, page, pageSize };
}

async function getGroup(_credentials, params) {
  const group = find(params.securityGroupId);
  return {
    group: {
      id: group.id, name: group.name, description: group.description, vpcId: group.vpcId,
      networkType: group.vpcId ? 'vpc' : 'classic', type: group.type,
      ruleCount: group.rules.length, creationTime: group.creationTime, regionId: group.regionId,
    },
    rules: clone(group.rules).map((rule) => ({ ...rule, policy: rule.policy || 'Accept', priority: rule.priority || 1 })),
    innerAccessPolicy: group.innerAccessPolicy,
    requestId: 'mock-request-id',
  };
}

async function createGroup(_credentials, params) {
  const id = `sg-mock${String(++seq).padStart(4, '0')}`;
  groups.unshift({
    id, name: params.name, description: params.description || '', vpcId: params.vpcId || '',
    type: params.type || 'normal', creationTime: new Date().toISOString(),
    regionId: params.regionId, innerAccessPolicy: 'Accept', rules: [],
  });
  return { id, requestId: 'mock-request-id' };
}

async function updateGroup(_credentials, params) {
  const group = find(params.securityGroupId);
  group.name = params.name;
  group.description = params.description || '';
  return { ok: true };
}

async function deleteGroup(_credentials, params) {
  const index = groups.findIndex((item) => item.id === params.securityGroupId);
  if (index < 0) throw badRequest('安全组不存在', 'NotFound');
  groups.splice(index, 1);
  return { ok: true };
}

async function addRule(_credentials, params) {
  const group = find(params.securityGroupId);
  const rule = {
    ruleId: `sgr-${++ruleSeq}`, direction: params.direction, ipProtocol: params.ipProtocol,
    portRange: params.portRange, policy: params.policy || 'accept', priority: Number(params.priority ?? 1),
    description: params.description || '',
  };
  if (params.targetType === 'group') rule[params.direction === 'ingress' ? 'sourceGroupId' : 'destGroupId'] = params.groupId;
  else if (params.targetType === 'prefix') rule[params.direction === 'ingress' ? 'sourcePrefixListId' : 'destPrefixListId'] = params.prefixListId;
  else if (params.targetType === 'ipv6') rule[params.direction === 'ingress' ? 'ipv6SourceCidrIp' : 'ipv6DestCidrIp'] = params.cidr;
  else rule[params.direction === 'ingress' ? 'sourceCidrIp' : 'destCidrIp'] = params.cidr;
  group.rules.push(rule);
  return { ok: true };
}

async function deleteRule(_credentials, params) {
  const group = find(params.securityGroupId);
  group.rules = group.rules.filter((rule) => rule.ruleId !== params.ruleId);
  return { ok: true };
}

async function updateRule(_credentials, params) {
  const group = find(params.securityGroupId);
  const rule = group.rules.find((item) => item.ruleId === params.ruleId);
  if (!rule) throw badRequest('规则不存在', 'NotFound');
  rule.description = params.description || '';
  rule.priority = Number(params.priority ?? 1);
  return { ok: true };
}

async function getReferences(_credentials, params) {
  find(params.securityGroupId);
  return [{ securityGroupId: params.securityGroupId, referencingGroups: ['sg-mock0002'] }];
}

module.exports = {
  DEFAULT_REGION, verify, listRegions, listGroups, getGroup, createGroup, updateGroup,
  deleteGroup, addRule, deleteRule, updateRule, getReferences,
};
