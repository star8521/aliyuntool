'use strict';

const state = {
  config: null,
  session: null,
  regions: [],
  groups: [],
  total: 0,
  page: 1,
  pageSize: 20,
  keyword: '',
  networkType: '',
  detail: null,
  activeTab: 'ingress',
};

const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value == null ? '' : value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

async function api(path, options = {}) {
  const headers = { 'X-Requested-With': 'XMLHttpRequest' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    ...options,
    headers: { ...headers, ...(options.headers || {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  let data;
  try { data = await response.json(); } catch { data = {}; }
  if (!response.ok) {
    const error = new Error(data.error?.message || `请求失败（${response.status}）`);
    error.status = response.status;
    error.code = data.error?.code;
    throw error;
  }
  return data;
}

function queryWithRegion(path, regionId) {
  if (!regionId) return path;
  return `${path}${path.includes('?') ? '&' : '?'}regionId=${encodeURIComponent(regionId)}`;
}

function toast(message, type = 'info') {
  const node = document.createElement('div');
  node.className = `toast ${type}`;
  node.textContent = message;
  $('#toast-root').appendChild(node);
  setTimeout(() => {
    node.style.opacity = '0';
    node.style.transition = 'opacity .25s';
    setTimeout(() => node.remove(), 250);
  }, 3600);
}

function handleError(err) {
  if (err.status === 401) {
    showLogin('登录已失效，请重新输入 AccessKey');
    return;
  }
  toast(err.message || '操作失败', 'error');
}

async function withLoading(label, task) {
  $('#loading-text').textContent = label;
  $('#loading').classList.remove('hidden');
  try { return await task(); } finally { $('#loading').classList.add('hidden'); }
}

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return esc(value);
  return date.toLocaleString('zh-CN', { hour12: false });
}

/* ---------- 登录 / 视图切换 ---------- */
function showLogin(message) {
  $('#app-view').classList.add('hidden');
  $('#login-view').classList.remove('hidden');
  closeDrawer();
  closeModal();
  const box = $('#login-error');
  if (message) { box.textContent = message; box.classList.remove('hidden'); }
  else box.classList.add('hidden');
  $('#login-submit').disabled = false;
}

function showApp() {
  $('#login-view').classList.add('hidden');
  $('#app-view').classList.remove('hidden');
  state.page = 1;
  $('#account-name').textContent = state.session.maskedAccessKeyId;
  renderRegionSelect();
  loadGroups();
}

function renderRegionSelect() {
  const select = $('#region-select');
  const current = state.session.regionId || state.config.defaultRegion;
  if (current !== 'all' && !state.regions.some((item) => item.id === current)) {
    state.regions = [{ id: current, name: current }, ...state.regions];
  }
  select.innerHTML = [
    '<option value="all">全部地域（当前账号汇总）</option>',
    ...state.regions.map((item) =>
      `<option value="${esc(item.id)}">${esc(item.name)}（${esc(item.id)}）</option>`),
  ].join('');
  select.value = current;
  $('#page-subtitle').textContent = current === 'all'
    ? `当前账号全部地域 · 共 ${state.total} 个安全组`
    : `地域 ${current} · 共 ${state.total} 个安全组`;
}

/* ---------- 安全组列表 ---------- */
async function loadGroups() {
  const query = new URLSearchParams({
    page: String(state.page),
    pageSize: String(state.pageSize),
    keyword: state.keyword,
  });
  if (state.networkType) query.set('networkType', state.networkType);
  try {
    const data = await api(`/security-groups?${query.toString()}`);
    state.groups = data.list || [];
    state.total = data.total || 0;
    if (data.warnings && data.warnings.length) {
      toast(`部分地域读取失败：${data.warnings[0]}`, 'error');
    }
    renderGroups();
    renderRegionSelect();
  } catch (err) { handleError(err); }
}

function renderGroups() {
  const tbody = $('#group-tbody');
  if (!state.groups.length) {
    tbody.innerHTML = '<tr class="empty-row"><td colspan="6">当前地域没有匹配的安全组，试试调整筛选条件或新建一个。</td></tr>';
  } else {
    tbody.innerHTML = state.groups.map((group) => {
      const isVpc = group.networkType === 'vpc';
      return `<tr>
        <td><div class="cell-title">${esc(group.name)}</div><div class="cell-sub">${esc(group.id)}</div></td>
        <td class="cell-muted">${esc(group.description || '—')}</td>
        <td><span class="badge ${isVpc ? 'blue' : ''}">${isVpc ? 'VPC' : '经典网络'}</span>
          <div class="cell-sub">${esc(group.vpcId || '—')}</div>
          ${state.session.regionId === 'all' ? `<div class="cell-sub">${esc(group.regionId)}</div>` : ''}</td>
        <td>${group.ruleCount == null ? '—' : esc(group.ruleCount)}</td>
        <td class="cell-muted">${formatTime(group.creationTime)}</td>
        <td><div class="actions">
          <button class="button button-link" data-action="detail" data-id="${esc(group.id)}" data-region="${esc(group.regionId || state.session.regionId)}">详情</button>
          <button class="button button-link" data-action="edit" data-id="${esc(group.id)}" data-region="${esc(group.regionId || state.session.regionId)}">编辑</button>
          <button class="button button-link danger" data-action="delete" data-id="${esc(group.id)}" data-region="${esc(group.regionId || state.session.regionId)}">删除</button>
        </div></td>
      </tr>`;
    }).join('');
  }

  const pages = Math.max(1, Math.ceil(state.total / state.pageSize));
  $('#pagination').innerHTML = `
    <span>共 ${state.total} 条 · 第 ${state.page} / ${pages} 页</span>
    <button class="button button-xs" data-page="${state.page - 1}" ${state.page <= 1 ? 'disabled' : ''}>上一页</button>
    <button class="button button-xs" data-page="${state.page + 1}" ${state.page >= pages ? 'disabled' : ''}>下一页</button>`;

  const vpcCount = state.groups.filter((g) => g.networkType === 'vpc').length;
  const ruleCount = state.groups.reduce((sum, g) => sum + (Number(g.ruleCount) || 0), 0);
  $('#stats').innerHTML = `
    <div class="stat-card"><div class="stat-label">${state.session.regionId === 'all' ? '全部地域安全组' : '当前地域安全组'}</div><div class="stat-value">${state.total}</div></div>
    <div class="stat-card"><div class="stat-label">本页 VPC 网络</div><div class="stat-value">${vpcCount}</div></div>
    <div class="stat-card"><div class="stat-label">本页规则总数</div><div class="stat-value">${ruleCount || '—'}</div></div>`;
}

/* ---------- 详情抽屉 ---------- */
function closeDrawer() {
  $('#drawer-root').innerHTML = '';
  state.detail = null;
}

async function openDetail(id, regionId) {
  closeDrawer();
  state.detailRegion = regionId || state.session.regionId;
  $('#drawer-root').innerHTML = `
    <div class="drawer-backdrop" data-close="1"></div>
    <aside class="drawer">
      <div class="drawer-header">
        <div><h2>安全组详情</h2><p>${esc(id)}</p></div>
        <button class="button button-ghost button-sm" data-close="1" type="button">关闭</button>
      </div>
      <div class="drawer-body"><div class="empty-box">正在加载规则...</div></div>
    </aside>`;
  bindDrawerClose();
  try {
    const data = await api(queryWithRegion(`/security-groups/${encodeURIComponent(id)}`, state.detailRegion));
    state.detail = data;
    state.activeTab = 'ingress';
    renderDetail();
  } catch (err) { handleError(err); }
}

function bindDrawerClose() {
  $('#drawer-root').querySelectorAll('[data-close]').forEach((node) => {
    node.addEventListener('click', closeDrawer);
  });
}

function ruleTarget(rule) {
  if (rule.direction === 'ingress') {
    return rule.sourceCidrIp || rule.ipv6SourceCidrIp || rule.sourceGroupId || rule.sourcePrefixListId || '—';
  }
  return rule.destCidrIp || rule.ipv6DestCidrIp || rule.destGroupId || rule.destPrefixListId || '—';
}

function renderDetail() {
  const detail = state.detail;
  if (!detail) return;
  const group = detail.group;
  const regionId = group.regionId || state.detailRegion;
  const rules = detail.rules || [];
  const visible = rules.filter((rule) => rule.direction === state.activeTab);
  const body = $('#drawer-root .drawer-body');

  body.innerHTML = `
    <div class="info-grid">
      <div class="info-item"><div class="info-label">名称</div><div class="info-value">${esc(group.name)}</div></div>
      <div class="info-item"><div class="info-label">安全组类型</div><div class="info-value">${group.type === 'enterprise' ? '企业级' : '普通'}</div></div>
      <div class="info-item"><div class="info-label">VPC ID</div><div class="info-value">${esc(group.vpcId || '经典网络')}</div></div>
      <div class="info-item"><div class="info-label">地域</div><div class="info-value">${esc(regionId)}</div></div>
      <div class="info-item"><div class="info-label">内网连通策略</div><div class="info-value">${esc(detail.innerAccessPolicy || '—')}</div></div>
      <div class="info-item" style="grid-column: 1 / -1"><div class="info-label">描述</div><div class="info-value">${esc(group.description || '—')}</div></div>
    </div>
    <div class="tabs">
      <button class="tab ${state.activeTab === 'ingress' ? 'active' : ''}" data-tab="ingress">入方向规则 (${rules.filter((r) => r.direction === 'ingress').length})</button>
      <button class="tab ${state.activeTab === 'egress' ? 'active' : ''}" data-tab="egress">出方向规则 (${rules.filter((r) => r.direction === 'egress').length})</button>
    </div>
    <div class="section-head">
      <h3>${state.activeTab === 'ingress' ? '入方向' : '出方向'}规则</h3>
      <button id="add-rule" class="button button-primary button-sm" type="button">+ 添加规则</button>
    </div>
    ${visible.length ? `<div class="rule-card"><table class="table">
      <thead><tr><th>优先级</th><th>策略</th><th>协议</th><th>端口范围</th><th>${state.activeTab === 'ingress' ? '源' : '目标'}</th><th>描述</th><th class="text-right">操作</th></tr></thead>
      <tbody>${visible.map((rule) => `<tr>
        <td>${esc(rule.priority)}</td>
        <td><span class="badge ${String(rule.policy).toLowerCase() === 'accept' ? 'green' : 'red'}">${String(rule.policy).toLowerCase() === 'accept' ? '允许' : '拒绝'}</span></td>
        <td>${esc(rule.ipProtocol)}</td>
        <td class="cell-muted">${esc(rule.portRange)}</td>
        <td class="rule-target">${esc(ruleTarget(rule))}</td>
        <td class="cell-muted">${esc(rule.description || '—')}</td>
        <td><div class="actions">
          <button class="button button-link" data-rule-action="edit" data-rule="${esc(rule.ruleId)}">编辑</button>
          <button class="button button-link danger" data-rule-action="delete" data-rule="${esc(rule.ruleId)}">删除</button>
        </div></td>
      </tr>`).join('')}</tbody></table></div>` : '<div class="empty-box">暂无规则，点击右上角添加一条。</div>'}
    <div style="margin-top:16px;display:flex;gap:8px">
      <button id="view-references" class="button button-ghost button-sm" type="button">查看引用此安全组的安全组</button>
    </div>
    <div id="references-box"></div>`;

  body.querySelectorAll('[data-tab]').forEach((node) => {
    node.addEventListener('click', () => { state.activeTab = node.dataset.tab; renderDetail(); });
  });
  $('#add-rule').addEventListener('click', () => openRuleModal(group.id, state.activeTab, regionId));
  $('#view-references').addEventListener('click', () => loadReferences(group.id, regionId));
  body.querySelectorAll('[data-rule-action]').forEach((node) => {
    const rule = visible.find((item) => item.ruleId === node.dataset.rule);
    node.addEventListener('click', () => {
      if (node.dataset.ruleAction === 'edit') openRuleEditModal(group.id, rule, regionId);
      else confirmDeleteRule(group.id, rule, regionId);
    });
  });
}

async function loadReferences(id, regionId) {
  const box = $('#references-box');
  box.innerHTML = '<div class="empty-box" style="padding:20px">加载中...</div>';
  try {
    const data = await api(queryWithRegion(`/security-groups/${encodeURIComponent(id)}/references`, regionId || state.detailRegion));
    const items = data.list || [];
    box.innerHTML = `<div class="info-item" style="margin-top:12px">
      <div class="info-label">引用资源</div>
      <div class="info-value">${items.length ? items.map((item) => esc((item.referencingGroups || []).join(', ') || '无引用')).join('<br>') : '暂无其他安全组引用此安全组'}</div>
    </div>`;
  } catch (err) { handleError(err); }
}

/* ---------- 弹窗 ---------- */
function closeModal() { $('#modal-root').innerHTML = ''; }

function openModal({ title, subtitle, body, footer, wide = false }) {
  closeModal();
  $('#modal-root').innerHTML = `
    <div class="modal-backdrop">
      <div class="modal ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true">
        <div class="modal-header"><h2>${esc(title)}</h2>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div>
        <div class="modal-body">${body}</div>
        <div class="modal-footer">${footer}</div>
      </div>
    </div>`;
  const backdrop = $('#modal-root .modal-backdrop');
  backdrop.addEventListener('click', (event) => { if (event.target === backdrop) closeModal(); });
}

function openCreateModal() {
  const regionField = state.session.regionId === 'all'
    ? `<div class="form-row"><label for="sg-region">创建地域</label>
        <select id="sg-region" class="form-select">${state.regions.map((item) =>
          `<option value="${esc(item.id)}">${esc(item.name)}（${esc(item.id)}）</option>`).join('')}</select></div>`
    : '';
  openModal({
    title: '新建安全组',
    subtitle: '安全组创建后默认不包含任何规则',
    body: `
      ${regionField}
      <div class="form-row"><label for="sg-name">安全组名称 <span class="help">2-128 字符</span></label>
        <input id="sg-name" class="form-input" maxlength="128" placeholder="例如：api-servers"></div>
      <div class="form-row"><label for="sg-desc">描述</label>
        <textarea id="sg-desc" class="form-textarea" maxlength="512" placeholder="用途说明（可选）"></textarea></div>
      <div class="form-grid">
        <div class="form-row"><label for="sg-vpc">VPC ID <span class="help">留空为经典网络</span></label>
          <input id="sg-vpc" class="form-input" maxlength="64" placeholder="vpc-xxxxxxxx"></div>
        <div class="form-row"><label for="sg-type">安全组类型</label>
          <select id="sg-type" class="form-select"><option value="normal">普通安全组</option><option value="enterprise">企业级安全组</option></select></div>
      </div>`,
    footer: `<button class="button" data-cancel type="button">取消</button><button id="sg-submit" class="button button-primary" type="button">创建</button>`,
  });
  $('#modal-root [data-cancel]').addEventListener('click', closeModal);
  $('#sg-submit').addEventListener('click', async () => {
    const body = {
      name: $('#sg-name').value.trim(),
      description: $('#sg-desc').value.trim(),
      vpcId: $('#sg-vpc').value.trim(),
      type: $('#sg-type').value,
      regionId: $('#sg-region') ? $('#sg-region').value : state.session.regionId,
    };
    try {
      await withLoading('正在创建...', () => api('/security-groups', { method: 'POST', body }));
      closeModal(); toast('安全组已创建', 'success'); loadGroups();
    } catch (err) { handleError(err); }
  });
}

function openEditModal(group) {
  openModal({
    title: '编辑安全组',
    subtitle: group.id,
    body: `
      <div class="form-row"><label for="sg-name">安全组名称</label>
        <input id="sg-name" class="form-input" maxlength="128" value="${esc(group.name)}"></div>
      <div class="form-row"><label for="sg-desc">描述</label>
        <textarea id="sg-desc" class="form-textarea" maxlength="512">${esc(group.description)}</textarea></div>`,
    footer: `<button class="button" data-cancel type="button">取消</button><button id="sg-submit" class="button button-primary" type="button">保存</button>`,
  });
  $('#modal-root [data-cancel]').addEventListener('click', closeModal);
  $('#sg-submit').addEventListener('click', async () => {
    const body = {
      name: $('#sg-name').value.trim(),
      description: $('#sg-desc').value.trim(),
      regionId: group.regionId || state.session.regionId,
    };
    try {
      await withLoading('正在保存...', () => api(`/security-groups/${encodeURIComponent(group.id)}`, { method: 'PATCH', body }));
      closeModal(); toast('已保存', 'success'); loadGroups();
      if (state.detail) openDetail(group.id, body.regionId);
    } catch (err) { handleError(err); }
  });
}

function confirmDeleteGroup(group) {
  openModal({
    title: '删除安全组',
    subtitle: group.name,
    body: `<div class="alert alert-error">删除后无法恢复。若该安全组仍被实例引用，阿里云会拒绝删除请求。<br><br><strong>${esc(group.id)}</strong></div>`,
    footer: `<button class="button" data-cancel type="button">取消</button><button id="confirm-delete" class="button button-danger" type="button">确认删除</button>`,
  });
  $('#modal-root [data-cancel]').addEventListener('click', closeModal);
  $('#confirm-delete').addEventListener('click', async () => {
    try {
      await withLoading('正在删除...', () => api(`/security-groups/${encodeURIComponent(group.id)}`, {
        method: 'DELETE', body: { regionId: group.regionId || state.session.regionId },
      }));
      closeModal(); toast('安全组已删除', 'success');
      if (state.detail) closeDrawer();
      loadGroups();
    } catch (err) { handleError(err); }
  });
}

function openRuleModal(groupId, direction, regionId) {
  const labels = { cidr: 'IPv4 地址 / CIDR', ipv6: 'IPv6 地址 / CIDR', group: '安全组 ID', prefix: '前缀列表 ID' };
  openModal({
    title: direction === 'ingress' ? '添加入方向规则' : '添加出方向规则',
    subtitle: groupId,
    body: `
      <div class="form-grid">
        <div class="form-row"><label for="rule-protocol">协议</label>
          <select id="rule-protocol" class="form-select">
            <option value="tcp">TCP</option><option value="udp">UDP</option>
            <option value="icmp">ICMP</option><option value="gre">GRE</option><option value="all">ALL</option>
          </select></div>
        <div class="form-row"><label for="rule-port">端口范围 <span class="help">TCP/UDP 必填，如 80/80</span></label>
          <input id="rule-port" class="form-input" value="80/80" maxlength="64"></div>
        <div class="form-row"><label for="rule-policy">策略</label>
          <select id="rule-policy" class="form-select"><option value="accept">允许 Accept</option><option value="drop">拒绝 Drop</option></select></div>
        <div class="form-row"><label for="rule-priority">优先级 <span class="help">1-100</span></label>
          <input id="rule-priority" class="form-input" type="number" min="1" max="100" value="1"></div>
      </div>
      <div class="form-row"><label for="rule-target-type">授权对象类型</label>
        <select id="rule-target-type" class="form-select">
          <option value="cidr">IPv4 CIDR</option><option value="ipv6">IPv6 CIDR</option>
          <option value="group">安全组</option><option value="prefix">前缀列表</option>
        </select></div>
      <div class="form-row"><label id="rule-target-label" for="rule-target">${labels.cidr}</label>
        <input id="rule-target" class="form-input" placeholder="0.0.0.0/0" maxlength="128"></div>
      <div class="form-row"><label for="rule-desc">规则描述</label>
        <textarea id="rule-desc" class="form-textarea" maxlength="512" placeholder="例如：允许公网 HTTPS 访问"></textarea></div>
      <div class="alert alert-info">提示：TCP/UDP 必须填写具体端口范围（如 <code>80/80</code>）；ALL/ICMP/GRE 请使用 <code>-1/-1</code>。放开 0.0.0.0/0 前请确认安全风险。</div>`,
    footer: `<button class="button" data-cancel type="button">取消</button><button id="rule-submit" class="button button-primary" type="button">添加规则</button>`,
  });
  $('#modal-root [data-cancel]').addEventListener('click', closeModal);
  $('#rule-target-type').addEventListener('change', (event) => {
    const type = event.target.value;
    $('#rule-target-label').textContent = labels[type];
    $('#rule-target').placeholder = type === 'cidr' ? '0.0.0.0/0' : type === 'ipv6' ? '::/0' : `${type === 'group' ? 'sg-' : 'pl-'}`;
  });
  $('#rule-protocol').addEventListener('change', (event) => {
    const protocol = event.target.value;
    if (['all', 'icmp', 'gre'].includes(protocol)) {
      $('#rule-port').value = '-1/-1';
    } else if ($('#rule-port').value === '-1/-1') {
      $('#rule-port').value = '80/80';
    }
  });
  $('#rule-submit').addEventListener('click', async () => {
    const targetType = $('#rule-target-type').value;
    const target = $('#rule-target').value.trim();
    const body = {
      direction,
      ipProtocol: $('#rule-protocol').value,
      portRange: $('#rule-port').value.trim(),
      policy: $('#rule-policy').value,
      priority: Number($('#rule-priority').value),
      targetType,
      description: $('#rule-desc').value.trim(),
      regionId: regionId || state.session.regionId,
    };
    if (targetType === 'group') body.groupId = target;
    else if (targetType === 'prefix') body.prefixListId = target;
    else body.cidr = target;
    try {
      await withLoading('正在添加规则...', () => api(`/security-groups/${encodeURIComponent(groupId)}/rules`, { method: 'POST', body }));
      closeModal(); toast('规则已添加', 'success');
      openDetail(groupId, body.regionId);
      loadGroups();
    } catch (err) { handleError(err); }
  });
}

function openRuleEditModal(groupId, rule, regionId) {
  openModal({
    title: '编辑规则',
    subtitle: `${rule.ruleId} · ${rule.ipProtocol} ${rule.portRange}`,
    body: `
      <div class="form-grid">
        <div class="form-row"><label for="rule-priority">优先级 <span class="help">1-100</span></label>
          <input id="rule-priority" class="form-input" type="number" min="1" max="100" value="${esc(rule.priority)}"></div>
        <div class="form-row"><label for="rule-policy-display">策略</label>
          <input id="rule-policy-display" class="form-input" value="${esc(rule.policy)}" disabled></div>
      </div>
      <div class="form-row"><label for="rule-desc">规则描述</label>
        <textarea id="rule-desc" class="form-textarea" maxlength="512">${esc(rule.description)}</textarea></div>
      <div class="alert alert-info">阿里云仅支持修改规则的描述和优先级。协议、端口与授权对象需要删除后重新添加。</div>`,
    footer: `<button class="button" data-cancel type="button">取消</button><button id="rule-submit" class="button button-primary" type="button">保存</button>`,
  });
  $('#modal-root [data-cancel]').addEventListener('click', closeModal);
  $('#rule-submit').addEventListener('click', async () => {
    const body = {
      priority: Number($('#rule-priority').value),
      description: $('#rule-desc').value.trim(),
      regionId: regionId || state.session.regionId,
    };
    try {
      await withLoading('正在保存...', () => api(`/security-groups/${encodeURIComponent(groupId)}/rules/${encodeURIComponent(rule.ruleId)}`, { method: 'PATCH', body }));
      closeModal(); toast('规则已更新', 'success'); openDetail(groupId, body.regionId);
    } catch (err) { handleError(err); }
  });
}

function confirmDeleteRule(groupId, rule, regionId) {
  openModal({
    title: '删除规则',
    subtitle: rule.ruleId,
    body: `<div class="alert alert-error">将撤销以下规则，操作不可恢复：<br><br>
      <strong>${esc(rule.ipProtocol)} ${esc(rule.portRange)}</strong> · ${esc(ruleTarget(rule))}</div>`,
    footer: `<button class="button" data-cancel type="button">取消</button><button id="confirm-delete" class="button button-danger" type="button">确认删除</button>`,
  });
  $('#modal-root [data-cancel]').addEventListener('click', closeModal);
  $('#confirm-delete').addEventListener('click', async () => {
    try {
      await withLoading('正在撤销规则...', () => api(`/security-groups/${encodeURIComponent(groupId)}/rules/${encodeURIComponent(rule.ruleId)}`, {
        method: 'DELETE', body: { direction: rule.direction, regionId: regionId || state.session.regionId },
      }));
      closeModal(); toast('规则已撤销', 'success'); openDetail(groupId, regionId); loadGroups();
    } catch (err) { handleError(err); }
  });
}

function openHelpModal() {
  const policy = `{
  "Version": "1",
  "Statement": [{
    "Effect": "Allow",
    "Action": [
      "ecs:DescribeRegions",
      "ecs:DescribeSecurityGroups",
      "ecs:DescribeSecurityGroupAttribute",
      "ecs:DescribeSecurityGroupReferences",
      "ecs:CreateSecurityGroup",
      "ecs:ModifySecurityGroupAttribute",
      "ecs:DeleteSecurityGroup",
      "ecs:AuthorizeSecurityGroup",
      "ecs:AuthorizeSecurityGroupEgress",
      "ecs:RevokeSecurityGroup",
      "ecs:RevokeSecurityGroupEgress",
      "ecs:ModifySecurityGroupRule"
    ],
    "Resource": "*"
  }]
}`;
  openModal({
    title: '权限与安全说明',
    subtitle: '推荐使用最小权限的 RAM 用户 AccessKey',
    wide: true,
    body: `
      <ul class="help-list">
        <li>登录时会调用 <code>DescribeSecurityGroups</code> 验证 AccessKey；验证失败不会创建会话。</li>
        <li>凭据经 AES-256-GCM 加密后写入 HttpOnly + SameSite=Strict Cookie，服务端不落盘、不记录日志。</li>
        <li>容器重启且未设置 <code>SESSION_SECRET</code> 时，所有会话失效，需要重新登录。</li>
        <li>生产环境请通过 HTTPS 访问，或设置 <code>COOKIE_SECURE=true</code> 强制安全 Cookie。</li>
        <li>企业级安全组的规则数量有上限，添加前请确认配额。</li>
      </ul>
      <h3 style="font-size:14px;margin:20px 0 8px">RAM 自定义权限策略示例</h3>
      <pre style="background:var(--surface-soft);border:1px solid var(--border);border-radius:8px;padding:12px;overflow:auto;font-size:12px;line-height:1.6">${esc(policy)}</pre>`,
    footer: `<button class="button button-primary" data-cancel type="button">知道了</button>`,
  });
  $('#modal-root [data-cancel]').addEventListener('click', closeModal);
}

/* ---------- 事件绑定 ---------- */
async function bootstrap() {
  try {
    state.config = await api('/config');
  } catch {
    toast('无法加载应用配置', 'error');
    return;
  }
  $('#login-region').value = state.config.defaultRegion;
  if (state.config.mockMode) {
    $('#login-error').textContent = '当前运行在演示模式（MOCK_MODE=true），任意 AccessKey 均可登录。';
    $('#login-error').classList.remove('hidden');
  }
  try {
    state.session = await api('/session');
    state.regions = (await api('/regions')).list || [];
    showApp();
  } catch {
    showLogin();
  }
}

$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const body = {
    accessKeyId: $('#login-ak').value.trim(),
    accessKeySecret: $('#login-sk').value,
    regionId: $('#login-region').value.trim() || state.config.defaultRegion,
  };
  $('#login-submit').disabled = true;
  $('#login-error').classList.add('hidden');
  try {
    const data = await withLoading('正在验证 AccessKey...', () => api('/login', { method: 'POST', body }));
    state.session = data;
    state.regions = data.regions || [];
    $('#login-sk').value = '';
    showApp();
    toast('登录成功', 'success');
  } catch (err) {
    $('#login-error').textContent = err.message || '登录失败';
    $('#login-error').classList.remove('hidden');
  } finally {
    $('#login-submit').disabled = false;
  }
});

$('#toggle-secret').addEventListener('click', () => {
  const input = $('#login-sk');
  input.type = input.type === 'password' ? 'text' : 'password';
});

$('#logout-button').addEventListener('click', async () => {
  try { await api('/logout', { method: 'POST', body: {} }); } catch { /* 忽略 */ }
  state.session = null;
  state.groups = [];
  showLogin();
});

$('#region-select').addEventListener('change', async (event) => {
  const regionId = event.target.value;
  try {
    await withLoading('正在切换地域...', () => api('/region', { method: 'POST', body: { regionId } }));
    state.session.regionId = regionId;
    state.page = 1;
    loadGroups();
    toast(`已切换至 ${regionId}`, 'success');
  } catch (err) {
    handleError(err);
    event.target.value = state.session.regionId;
  }
});

$('#create-button').addEventListener('click', openCreateModal);
$('#refresh-button').addEventListener('click', () => loadGroups());
$('#sidebar-refresh').addEventListener('click', () => loadGroups());
$('#help-button').addEventListener('click', openHelpModal);
$('#sidebar-help').addEventListener('click', openHelpModal);
$('#search-button').addEventListener('click', () => {
  state.keyword = $('#search-input').value.trim();
  state.networkType = $('#network-filter').value;
  state.page = 1;
  loadGroups();
});
$('#search-input').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') $('#search-button').click();
});

$('#group-tbody').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const group = state.groups.find((item) => item.id === button.dataset.id);
  if (!group) return;
  const regionId = button.dataset.region || state.session.regionId;
  if (button.dataset.action === 'detail') openDetail(group.id, regionId);
  else if (button.dataset.action === 'edit') openEditModal({ ...group, regionId });
  else if (button.dataset.action === 'delete') confirmDeleteGroup({ ...group, regionId });
});

$('#pagination').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-page]');
  if (!button || button.disabled) return;
  state.page = Number(button.dataset.page);
  loadGroups();
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  closeModal();
  closeDrawer();
});

bootstrap();
