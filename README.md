# CloneProcessOn · 初版

初版使用 .NET 10、ASP.NET Core、EF Core、SQL Server 和自托管 draw.io。业务 API 与编辑器静态资源在同一进程启动，宿主地址为 `http://localhost:5189`，编辑器 origin 为 `http://127.0.0.1:5190`。

## 在 Windows 启动

1. 安装 .NET 10 SDK，启动本地 SQL Server。默认用 Windows 集成认证连接 `localhost`，首次启动需要权限创建独立数据库 `FlowdeskPrototype`。也可用环境变量 `ConnectionStrings__Flowdesk` 连接空的专用 SQL Server 数据库。
2. 在项目目录内运行以下 PowerShell 命令。首次启动时设置至少 10 字符的管理员密码。初始化完毕后，后续运行可直接用 `dotnet run --no-launch-profile`。

   ```powershell
   $flowdeskSecret = Read-Host '设置 admin 的初始密码' -AsSecureString
   $env:FLOWDESK_BOOTSTRAP_PASSWORD = [System.Net.NetworkCredential]::new('', $flowdeskSecret).Password
   dotnet run --no-launch-profile
   ```

3. 打开 `http://localhost:5189`，用 `admin` 和刚设置的密码登录。进入「用户管理」，为普通用户创建账号，再退出并用该账号登录，体验版本和分享功能。分享链接在未登录的浏览器窗口中打开。

首次构建需要还原 NuGet 依赖。绘图静态资源由本地进程提供，保存的数据保存在 SQL Server。运行初始化依赖 EF Core `EnsureCreated`，当前面向全新原型数据库。

## 初版功能

- 管理员创建普通账号、浏览用户及全站图文档元数据。登录使用密码哈希和服务端会话，退出时撤销会话。
- 创建、打开、保存、查找和重命名自有图。列表分页和排序，删除可移入回收站，普通用户可还原未满 30 天的记录。
- 导入和下载原始 `.drawio`，在编辑器导出 PNG、SVG。版本保存、并发冲突处理、最近 20 版、历史预览和回滚。
- 生成带可选有效期的只读链接、查看状态和访问次数、撤销链接。完整链接仅在生成时显示，数据库保存 token 哈希。

功能页使用静态 HTML 和原生 JavaScript，业务入口为 ASP.NET Core Minimal API。待实现包括文件夹、协作者、所有权转交、复制、完整用户维护和角色授权、操作日志、回收站永久删除与定时清理，以及最终版的内网部署配置。项目完整设计与后续验收见 [实现方案](实现方案.md)。

## 已验证

- `dotnet build --no-restore` 编译通过，无警告。使用本机 SQL Server 的独立测试数据库验证权限边界、并发保存、20 版保留、回滚、`.drawio` 字节往返、回收还原及退出后会话失效。
- 使用禁用外部域名解析的 Edge 检查登录、图列表、本地编辑器加载与保存、PNG/SVG 下载和访客只读渲染。通过 API 复测撤销后页面和取图请求均返回 404。

## 第三方素材与 AI 使用

本地内核为 [draw.io v32.8.2](https://github.com/jgraph/drawio/tree/v32.8.2)，提交 `b998f67261024ae24fcdf05be8a565fabaeff832`，来源、许可证和版权信息见 [NOTICE](NOTICE) 及 [上游 LICENSE](third-party/drawio/LICENSE)。

AI 参与需求拆解、初版应用代码、界面、验证和文档编写。课程提交前应在此补充项目成员实际完成的人工验证、判断与修改。
