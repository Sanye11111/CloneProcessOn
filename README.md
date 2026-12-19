# CloneProcessOn

项目使用 .NET 10、ASP.NET Core、EF Core、SQL Server 和自托管 draw.io。业务 API 与编辑器静态资源在同一进程启动，默认工作台地址为 `http://localhost:5189`，编辑器地址为 `http://localhost:5190`。两者使用相同主机名和不同端口，以便编辑器入口复用工作台登录 Cookie。本地回环别名 `localhost`、`127.0.0.1` 和 `::1` 会按工作台请求地址自动匹配。

## 在 Windows 启动

1. 安装 .NET 10 SDK，启动本地 SQL Server。默认用 Windows 集成认证连接 `localhost`，首次启动需要权限创建独立数据库 `FlowdeskPrototype`。也可用环境变量 `ConnectionStrings__Flowdesk` 连接空的专用 SQL Server 数据库。
2. 在项目目录内运行以下 PowerShell 命令。首次启动时设置至少 10 字符的管理员密码。初始化完毕后，后续运行可直接用 `dotnet run --no-launch-profile`。

   ```powershell
   $flowdeskSecret = Read-Host '设置 admin 的初始密码' -AsSecureString
   $env:FLOWDESK_BOOTSTRAP_PASSWORD = [System.Net.NetworkCredential]::new('', $flowdeskSecret).Password
   dotnet run --no-launch-profile
   ```

3. 打开 `http://localhost:5189`，用 `admin` 和刚设置的密码登录。新用户可在登录页注册普通账号，管理员仍可从「用户管理」创建、停用和重置账号。进入「角色与权限」可为 Guest、User、Admin 配置全部已实现权限点。分享链接在未登录的浏览器窗口中打开。

首次构建需要还原 NuGet 依赖。绘图静态资源由本地进程提供，保存的数据保存在 SQL Server。首次启动会为初版数据库增量添加新表和字段，可继续使用已有账号和图文档。应用账号需要执行相应数据库 DDL 的权限。

## 功能

- 管理员可搜索、新增、停用和启用账号，重置密码、分配角色、维护权限和筛选操作日志。全站图文档页面只显示元数据。登录使用密码哈希和服务端会话，退出、修改密码、重置密码及变更账号状态后，原会话立即失效。
- 新建、编辑、搜索、排序、分页、重命名和另存流程图。可以设置归属文件夹，按标题、创建日期及文件夹筛选。删除文件夹时，图文档移回根目录。
- 回收站可还原和彻底删除，永久删除前须二次确认。应用启动时及后续每小时清理已满 30 天的记录。
- 导入和下载原始 `.drawio`，在编辑器导出 PNG、SVG。版本保存、并发冲突处理、最近 20 版、历史预览和回滚。
- 生成带可选有效期的只读链接，查看状态和访问次数，以及撤销链接。所有者可添加查看或编辑协作者、调整权限、移除协作者和转交图文档。转交后原所有者成为编辑协作者，旧分享链接失效。完整链接仅在生成时显示，数据库保存 token 哈希。撤销后后续内容请求立即失效，已打开的前台访客页通过状态探测移除画布。

功能页使用静态 HTML 和原生 JavaScript，业务入口为 ASP.NET Core Minimal API。管理员可修改三种角色对全部已实现权限点的配置；新增授权与撤销项均保存于 SQL Server。角色配置入口要求 Admin 身份，账号管理权限可配置给其他角色，当前管理员不能停用自己或更改自己的角色。

## 内网发布

在开发机执行 `dotnet publish CloneProcessOn.csproj -c Release -o <输出目录>`，复制发布目录到装有 .NET 10 ASP.NET Core Runtime 的内网主机。从该目录运行 `dotnet CloneProcessOn.dll`。发布目录含浏览器运行所需的 draw.io 静态资源及许可证，源码随项目目录中的 `third-party/drawio` 提供。

通过 `Hosting__SiteOrigin` 和 `Hosting__EditorOrigin` 指定客户端浏览器可访问的两个内网地址。两者须使用同一内网主机名和不同端口，例如 `http://diagrams.intranet:5189` 与 `http://diagrams.intranet:5190`，并都解析到部署主机，以便编辑器入口复用工作台登录 Cookie。仅本机回环的不同写法（`localhost`、`127.0.0.1`、`::1`）会随当前请求主机自动匹配。用 `ConnectionStrings__Flowdesk` 配置专用 SQL Server 数据库。首次启动的管理员密码设置方式与本地一致。HTTPS 部署需要为 Kestrel 配置受信任证书。

## 设计与验收

- [系统设计](docs/设计文档.md) 含类图、两张状态机、权限矩阵和代码定位。
- [非功能需求与验收](docs/非功能需求与验收.md) 含实测结果、复测命令和 26 项功能清单。
- [技术选型说明](output/pdf/技术选型说明.pdf) 含集成对比、固定版本验证、局限及部署方式。
- [AI 使用声明](docs/AI使用声明.md) 记录已知的人工判断和 AI 参与范围。

## 第三方源码

本地内核为 [draw.io v32.8.2](https://github.com/jgraph/drawio/tree/v32.8.2)，提交 `b998f67261024ae24fcdf05be8a565fabaeff832`，来源、许可证和版权信息见 [NOTICE](NOTICE) 及 [上游 LICENSE](third-party/drawio/LICENSE)。
