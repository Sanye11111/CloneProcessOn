# CloneProcessOn · v2

项目使用 .NET 10、ASP.NET Core、EF Core、SQL Server 和自托管 draw.io。业务 API 与编辑器静态资源在同一进程启动，默认工作台地址为 `http://localhost:5189`，编辑器地址为 `http://127.0.0.1:5190`。

## 在 Windows 启动

1. 安装 .NET 10 SDK，启动本地 SQL Server。默认用 Windows 集成认证连接 `localhost`，首次启动需要权限创建独立数据库 `FlowdeskPrototype`。也可用环境变量 `ConnectionStrings__Flowdesk` 连接空的专用 SQL Server 数据库。
2. 在项目目录内运行以下 PowerShell 命令。首次启动时设置至少 10 字符的管理员密码。初始化完毕后，后续运行可直接用 `dotnet run --no-launch-profile`。

   ```powershell
   $flowdeskSecret = Read-Host '设置 admin 的初始密码' -AsSecureString
   $env:FLOWDESK_BOOTSTRAP_PASSWORD = [System.Net.NetworkCredential]::new('', $flowdeskSecret).Password
   dotnet run --no-launch-profile
   ```

3. 打开 `http://localhost:5189`，用 `admin` 和刚设置的密码登录。进入「用户管理」，为普通用户创建账号，再退出并用该账号登录，体验版本和分享功能。分享链接在未登录的浏览器窗口中打开。

首次构建需要还原 NuGet 依赖。绘图静态资源由本地进程提供，保存的数据保存在 SQL Server。v2 首次启动会为初版数据库增量添加新表和字段，可继续使用已有账号和图文档。应用账号需要执行相应数据库 DDL 的权限。

## v2 功能

- 管理员可搜索、新增、停用和启用账号，重置密码、分配角色、维护权限和筛选操作日志。全站图文档页面只显示元数据。登录使用密码哈希和服务端会话，退出、修改密码、重置密码及变更账号状态后，原会话立即失效。
- 新建、编辑、搜索、排序、分页、重命名和另存流程图。可以设置归属文件夹，按标题、创建日期及文件夹筛选。删除文件夹时，图文档移回根目录。
- 回收站可还原和彻底删除，永久删除前须二次确认。应用启动时及后续每小时清理已满 30 天的记录。
- 导入和下载原始 `.drawio`，在编辑器导出 PNG、SVG。版本保存、并发冲突处理、最近 20 版、历史预览和回滚。
- 生成带可选有效期的只读链接，查看状态和访问次数，以及撤销链接。所有者可添加查看或编辑协作者、调整权限、移除协作者和转交图文档。转交后原所有者成为编辑协作者，旧分享链接失效。完整链接仅在生成时显示，数据库保存 token 哈希。

功能页使用静态 HTML 和原生 JavaScript，业务入口为 ASP.NET Core Minimal API。权限矩阵的空白项固定，管理员可调整题目授权上限内的权限。管理员用户管理权限固定启用，当前管理员不能停用自己或变更自己的角色。

## 内网发布

在开发机执行 `dotnet publish CloneProcessOn.csproj -c Release -o <输出目录>`，复制发布目录到装有 .NET 10 ASP.NET Core Runtime 的内网主机。从该目录运行 `dotnet CloneProcessOn.dll`。发布目录含浏览器运行所需的 draw.io 静态资源及许可证，源码随项目目录中的 `third-party/drawio` 提供。

通过 `Hosting__SiteOrigin` 和 `Hosting__EditorOrigin` 指定客户端浏览器可访问的两个内网地址。两者需要不同主机名和端口，例如 `http://diagrams.intranet:5189` 与 `http://draw.intranet:5190`，并都解析到部署主机。用 `ConnectionStrings__Flowdesk` 配置专用 SQL Server 数据库。首次启动的管理员密码设置方式与本地一致。HTTPS 部署需要为 Kestrel 配置受信任证书。

## 设计与验证

- [实现方案](实现方案.md)记录最初的设计和权限矩阵。当前资源权限由 `Application/DiagramService.cs` 和 `Web/DiagramEndpoints.cs` 控制，业务端点策略在 `Program.cs`，匿名分享还须通过 `DiagramService.ValidShare` 校验。
- 使用本机 SQL Server 回归初版数据库升级、并发保存、20 版保留、回滚、原文件字节往返和权限边界。v2 增量验证覆盖文件夹删除、协作者读写边界和转交、角色权限、账号状态、日志筛选和永久删除。
- 使用限制外部域名解析的 Edge 检查登录、工作台、本地编辑器加载和保存、PNG/SVG 下载以及访客只读渲染。

## 第三方素材与 AI 使用

本地内核为 [draw.io v32.8.2](https://github.com/jgraph/drawio/tree/v32.8.2)，提交 `b998f67261024ae24fcdf05be8a565fabaeff832`，来源、许可证和版权信息见 [NOTICE](NOTICE) 及 [上游 LICENSE](third-party/drawio/LICENSE)。

AI 参与需求拆解、v1/v2 应用代码、界面、验证和文档编写。课程提交前应在此补充项目成员实际完成的人工验证、判断与修改。
