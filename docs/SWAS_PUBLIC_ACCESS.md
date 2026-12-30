# student-affairs.site 无邀请码开放方案

用户最后决定取消邀请制。以下是通过全部门槛后的发布操作说明，代码合并或推送不等同于发布。

1. 仅以审核通过的版本构建 dist，附最小 deployment.json 版本标识。新发行目录包含 dist、server 下的 public-server、open-recognition、open-quota、flash-ledger 及被引用的 cloudflare 运行模块，不带试用数据或测评文件。保持原发行目录、Nginx 配置及服务可回退。
2. 单独建立空的 SAM_OPEN_STATE_DIR，服务用户独占且权限 0700。固定 SAM_OPEN_START 为带时区且精确到秒的开放时间，SAM_PUBLIC_PORT 使用独立回环端口，SAM_STATIC_DIR 指向发行版 dist。仅第一次以服务用户运行 `node server/public-server.mjs init`。以原服务端受保护的 EnvironmentFile 注入模型凭证，使用 `node server/public-server.mjs` 启动，禁止重置窗口或复用评测及旧试用账本。
3. 核对反向代理同时覆盖页面与 API。保留已有证书和 HTTPS 跳转，覆盖 Host、X-Real-IP 和 X-Forwarded-Proto，API 的 proxy_read_timeout 至少 100 秒。先验收独立端口，再执行 nginx -t，通过后平滑切换，失败恢复原配置。复核实际域名、版本、资源、空工作区、旧入口 410、用户主动发送匿名通知后的真实回执和任务确认。上线验证也须计入本轮评测总额。
4. 网页无需登录。正式站使用独立本机存储 student-affairs-public-e2，不迁移试用版。公开代理仅接收本次通知，不读取用户已有任务、项目和文件。云端识别从指定起点持续 30×24 小时，北京时间零点刷新每日计数。每个匿名会话与每个 IP 各限 20 次，全站每天 80 次，整期另限 30 元。共享校园网络可能共用 IP 额度，无实名系统无法精确按自然人计数。每次上游重试或修复也单独计数。有效期、预算、限额或异常只会停用云端，网页和本机功能仍开放。
