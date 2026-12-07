# 阿里云安全组管理工具

基于 AccessKey 登录的阿里云 ECS 安全组可视化管理工具，提供 Web UI，支持 Docker 部署。所有阿里云接口调用均由服务端通过官方 SDK 完成，浏览器不接触 AccessKey Secret。

## 功能

- 使用 AccessKey ID / AccessKey Secret 登录，服务端验证通过后创建加密会话
- **全部地域视图**：自动遍历账号下所有地域并汇总安全组；也可切换到单个地域查看
- 安全组列表支持关键词与网络类型筛选、分页
- 查看安全组详情、入方向/出方向规则、引用该安全组的其他安全组
- 新建、编辑、删除安全组
- 添加规则（IPv4 CIDR / IPv6 / 安全组 / 前缀列表，TCP/UDP/ICMP/GRE/ALL）
- 修改规则描述与优先级、按规则 ID 精确撤销规则
- 响应式界面，支持桌面与移动端浏览器

## 快速开始

### Docker Compose（推荐）

```bash
cp .env.example .env
# 编辑 .env，把 SESSION_SECRET 改成任意长随机字符串
docker compose up -d --build
```

打开 `http://服务器IP:8080`，输入 AccessKey ID、AccessKey Secret 和地域（如 `cn-hangzhou`）即可登录。

### Docker run

```bash
docker build -t aliyun-sg-manager:1.0.0 .
docker run -d --name aliyun-sg-manager \
  -p 8080:8080 \
  -e SESSION_SECRET="$(openssl rand -hex 32)" \
  -e DEFAULT_REGION=cn-hangzhou \
  --restart unless-stopped \
  aliyun-sg-manager:1.0.0
```

### 本地运行（需要 Node.js >= 20）

```bash
npm ci
npm start
# 打开 http://localhost:8080
```

想在没有真实 AccessKey 时体验界面，可启用演示模式：

```bash
MOCK_MODE=true npm start
```

演示模式下任意 AccessKey 均可登录，数据保存在内存中，重启后恢复初始状态。

## RAM 权限建议

不要用主账号 AccessKey。建议创建 RAM 用户，授予最小权限策略：

```json
{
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
}
```

如果只需要查看，可去掉 `Create*`、`Modify*`、`Delete*`、`Authorize*`、`Revoke*` 权限；此时页面上的写操作会返回阿里云的 403 错误。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8080` | 服务监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `SESSION_SECRET` | 随机（每次启动变化） | 会话加密主密钥，生产环境必须固定 |
| `SESSION_TTL_HOURS` | `12` | 会话有效期，范围 1-168 小时 |
| `DEFAULT_REGION` | `cn-hangzhou` | 登录页默认地域 |
| `TRUST_PROXY` | `1` | 信任的反向代理层数，直连可设 `0` |
| `COOKIE_SECURE` | 自动 | `true` 强制安全 Cookie（需 HTTPS），`false` 强制关闭 |
| `MOCK_MODE` | `false` | 演示模式 |
| `ECS_ENDPOINT` | 自动 | 自定义 ECS 服务端点，一般无需设置 |

## 安全设计

- 登录时仅用 AccessKey 调用一次 `DescribeSecurityGroups` 验证，失败不创建会话
- AccessKey ID/Secret 使用 AES-256-GCM 加密后写入 `HttpOnly` + `SameSite=Strict` Cookie，服务端不落盘
- 所有写接口要求 `X-Requested-With` 头，降低 CSRF 风险；登录接口有频率限制
- 错误信息统一脱敏，不会回显 AccessKey；日志不记录凭据
- 生产环境建议通过 HTTPS 反代访问，并设置 `SESSION_SECRET` 与 `COOKIE_SECURE=true`

## 主要接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/config` | 应用配置（公开） |
| POST | `/api/login` | 登录并写入加密会话 |
| POST | `/api/logout` | 退出登录 |
| GET | `/api/regions` | 可用地域 |
| POST | `/api/region` | 切换当前地域 |
| GET | `/api/security-groups` | 安全组列表 |
| GET | `/api/security-groups/:id` | 安全组详情与规则 |
| POST | `/api/security-groups` | 新建安全组 |
| PATCH | `/api/security-groups/:id` | 修改名称/描述 |
| DELETE | `/api/security-groups/:id` | 删除安全组 |
| POST | `/api/security-groups/:id/rules` | 添加规则 |
| PATCH | `/api/security-groups/:id/rules/:ruleId` | 修改规则描述/优先级 |
| DELETE | `/api/security-groups/:id/rules/:ruleId` | 撤销规则 |

## 常见问题

- **登录报 `InvalidAccessKeyId` / `SignatureDoesNotMatch`**：检查 AK/SK 是否填写正确，是否存在前后空格。
- **登录报 `Forbidden.RAM`**：RAM 用户缺少 ECS 相关权限，参照上方策略授权。
- **全部地域视图某些地域读取失败**：该 RAM 用户可能没有对应地域权限，页面会提示具体地域；切换到单地域操作即可。
- **全部地域视图下点新建/详情报错**：新建时需选择目标地域；详情与规则操作会自动带上列表中的地域信息。
- **容器重启后全部退出登录**：未设置 `SESSION_SECRET` 时每次启动会生成随机密钥，请设置固定值。
- **企业版安全组添加规则失败**：企业版安全组有规则数量上限，且不支持部分老参数，请先确认配额。
