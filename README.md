# TFRead · 个人跨设备在线小说阅读器

简约、护眼、有书卷气的自托管小说阅读 Web 应用。单容器 Docker 部署，专为个人在手机与电脑浏览器间无缝交替阅读设计。

## 功能特性

- **书架与导入**
  - 支持 **TXT**、**EPUB** 批量选择与拖拽上传。
  - **TXT 智能解析**：自动识别 UTF-8 / GBK / GB18030 / Big5 / UTF-16 编码；自动识别中英文常见章回、序章、番外等标题；无明显章回时自动按字数切分；支持预览并自定义正则/编码重新解析，且自动迁移原阅读进度。
  - **EPUB 安全渲染**：提取目录、封面与插图，服务端对章节 XHTML/SVG 去脚本净化并注入 CSP，前端基于 `foliate-js` 按需加载渲染与标准 CFI 定位。
  - 书架自动按最近阅读排序，支持无封面自动生成书卷风封面、搜索、重命名与删除。
- **高可靠阅读进度同步**
  - 按内容定位（TXT 为 `章节 + 精确字符偏移`，EPUB 为 `EPUB CFI`），手机与电脑无缝对齐到同一段落。
  - 位置变化后每 4 秒自动保存，切章、切后台、关闭页面立即保存；打开或从后台切回时优先拉取服务端最新进度。
  - **防旧页面覆盖双保险**：未发生真实翻页/滚动绝不上报；上报强制携带版本号（`baseVersion`），服务端事务校验发现过期直接返回 `409 Conflict` 拒绝覆盖，客户端自动同步到最新位置。
  - 断网自动暂存本地，联网后按同一版本规则补传；每本书保留最近 20 条阅读足迹，误跳转可一键返回。
- **沉浸阅读与视觉设计**
  - 支持 **左右翻页** 与 **上下滚动** 两种模式，几 MB、上千章长篇按章加载、目录虚拟滚动。
  - 手机与电脑的字号、行距、段距、页面宽度/边距、字体与翻页方式分开保存。
  - 暖米黄浅色（`#F5F4ED` / `#FAF9F5` / `#141413` / `#D97757`）与暖调深灰（`#262624` / `#D6D3C9`），默认跟随系统并支持手动切换，适配手机安全区域与单手操作。
- **单容器部署与安全**
  - 单密码登录（环境变量配置），长效滑动续期 Cookie，按 IP 限制错误尝试次数（15 分钟内连续失败 5 次锁定 15 分钟）。
  - SQLite 与书籍文件统一存放在 `/data`，复制该目录即可完整备份。

---

## 快速部署（Docker Compose）

1. 复制环境变量模板并修改登录密码：

```bash
cp .env.example .env
# 编辑 .env，设置强密码 AUTH_PASSWORD
```

2. 一键构建并启动：

```bash
docker compose up -d --build
```

3. 浏览器访问 `http://<你的服务器IP>:3000` 即可使用。

### 数据备份与迁移

所有数据均保存在挂载目录 `./data`（容器内 `/data`）：

```text
data/
├── tfread.db      # SQLite 数据库（书籍元数据、章节索引、进度、足迹、排版设置）
├── .secret        # 自动生成的会话签名密钥（重建容器不掉登录）
└── books/         # 上传的电子书原档、标准化文本与提取的封面
```

只需完整复制 `./data` 目录即可备份或迁移到新服务器；执行 `docker compose down && docker compose up -d` 重建容器不会丢失任何数据。

---

## 环境变量说明

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `AUTH_PASSWORD` | 空（无密码模式） | 登录密码，公网暴露时请务必配置 |
| `PORT` | `3000` | 服务监听端口 |
| `DATA_DIR` | `/data` | 数据库与书籍存储目录 |
| `SESSION_SECRET` | 自动生成至 `/data/.secret` | Cookie 签名密钥 |
| `TRUST_PROXY` | `true` | 位于反向代理后时设为 `true`，确保正确获取真实 IP 与 HTTPS 状态 |
| `MAX_UPLOAD_MB` | `100` | 单文件最大上传体积（MB） |

---

## HTTPS 反向代理与手机主屏幕（PWA）

将网页添加到手机主屏幕（PWA 全屏体验）需要通过 **HTTPS** 访问，推荐使用 Caddy 或 Nginx 反向代理。

### 方式一：Caddy（推荐，自动申请 HTTPS 证书）

```caddyfile
read.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

### 方式二：Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name read.example.com;

    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    # 允许上传大体积小说文件
    client_max_body_size 100M;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
    }
}
```

配置 HTTPS 后：
- **iPhone (Safari)**：打开网站 → 点击底部「分享」按钮 → 选择「添加到主屏幕」。
- **Android (Chrome / Edge)**：打开网站 → 点击右上角菜单 → 选择「添加到主屏幕 / 安装应用」。

---

## 本地开发与测试

需要 Node.js 22+：

```bash
# 安装依赖
npm install

# 运行后端单元测试与集成测试
npm test

# 构建前后端生产产物
npm run build

# 启动生产服务（默认监听 http://127.0.0.1:3000）
AUTH_PASSWORD=devpass DATA_DIR=./data npm start
```

开发模式热重载：分别在两个终端运行 `npm run dev:server` 和 `npm run dev:web`（访问 `http://localhost:5173`）。
