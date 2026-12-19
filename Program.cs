using System.Security.Claims;
using System.Net;
using System.Text.Json;
using CloneProcessOn.Application;
using CloneProcessOn.Domain;
using CloneProcessOn.Infrastructure;
using CloneProcessOn.Web;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.FileProviders;

var builder = WebApplication.CreateBuilder(args);
builder.Services.Configure<Microsoft.AspNetCore.Routing.RouteHandlerOptions>(options => options.ThrowOnBadRequest = false);
var siteOrigin = Origin(builder.Configuration["Hosting:SiteOrigin"] ?? "http://localhost:5189");
var editorOrigin = Origin(builder.Configuration["Hosting:EditorOrigin"] ?? "http://localhost:5190");
if (siteOrigin.Port == editorOrigin.Port || !SameHostOrLoopback(siteOrigin.Host, editorOrigin.Host))
    throw new InvalidOperationException("The site and editor must use the same host and different ports.");
var site = siteOrigin.GetLeftPart(UriPartial.Authority);
var editor = editorOrigin.GetLeftPart(UriPartial.Authority);
builder.WebHost.UseUrls(site, editor);
builder.WebHost.ConfigureKestrel(server => server.Limits.MaxRequestBodySize = DiagramService.Limit + 65536);
builder.Services.AddDbContext<FlowDb>(db => db.UseSqlServer(builder.Configuration.GetConnectionString("Flowdesk")));
builder.Services.AddScoped<DiagramService>();
builder.Services.AddScoped<Permissions>();
builder.Services.AddHostedService<TrashCleaner>();
builder.Services.AddScoped<IPasswordHasher<Account>, PasswordHasher<Account>>();
builder.Services.AddAntiforgery(o => o.HeaderName = "X-CSRF-Token");
builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme).AddCookie(options =>
{
    options.Cookie.Name = "Flowdesk.Session";
    options.Cookie.SameSite = SameSiteMode.Strict;
    options.ExpireTimeSpan = TimeSpan.FromHours(12);
    options.SlidingExpiration = false;
    options.Events.OnValidatePrincipal = async context =>
    {
        var hash = context.Principal?.FindFirstValue("session");
        var db = context.HttpContext.RequestServices.GetRequiredService<FlowDb>();
        var role = context.Principal?.FindFirstValue(ClaimTypes.Role);
        Guid.TryParse(context.Principal?.FindFirstValue("credential"), out var credential);
        if (hash is null || !await db.Sessions.AnyAsync(s => s.TokenHash == hash &&
            s.ExpiresAt > DateTimeOffset.UtcNow && !s.Account.Disabled && s.Account.Role == role &&
            s.Account.CredentialVersion == credential, context.HttpContext.RequestAborted))
            context.RejectPrincipal();
    };
    options.Events.OnRedirectToLogin = ctx =>
    {
        // API 未认证时返回 401，不重定向到 HTML 登录页。
        ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
        return Task.CompletedTask;
    };
    options.Events.OnRedirectToAccessDenied = ctx =>
    {
        // 已认证但缺少授权时返回 403。
        ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
        return Task.CompletedTask;
    };
});
var authorization = builder.Services.AddAuthorizationBuilder()
    // 未显式 AllowAnonymous 的端点默认要求通过 Cookie 认证。
    .SetFallbackPolicy(new AuthorizationPolicyBuilder().RequireAuthenticatedUser().Build());
// 将角色矩阵中的每个权限点注册为 ASP.NET Core policy。
// Endpoint 上的 RequireAuthorization(permission) 会在 endpoint 委托执行前触发此断言。
foreach (var permission in Permissions.All)
{
    authorization.AddPolicy(permission, p => p.RequireAuthenticatedUser().RequireAssertion(async context =>
    {
        if (context.Resource is not HttpContext http) return false;
        // 从 Cookie 的角色 Claim 解析有效权限；false 会由授权中间件拦截并返回 403。
        var role = context.User.Identity?.IsAuthenticated == true
            ? context.User.FindFirstValue(ClaimTypes.Role) : Roles.Guest;
        var grants = await http.RequestServices.GetRequiredService<Permissions>()
            .For(role, http.RequestAborted);
        return grants.Contains(permission);
    }));
}
authorization.AddPolicy("diagram.open", p => p.RequireAuthenticatedUser().RequireAssertion(async context =>
{
    if (context.Resource is not HttpContext http) return false;
    var grants = await http.RequestServices.GetRequiredService<Permissions>()
        .For(context.User.FindFirstValue(ClaimTypes.Role), http.RequestAborted);
    // 具体图是否可读仍由 DiagramEndpoints.Access / DiagramService.Accessible 限定。
    return grants.Contains("diagram.edit_own") || grants.Contains("diagram.edit_shared");
}));
authorization.AddPolicy("diagram.write", p => p.RequireAuthenticatedUser().RequireAssertion(async context =>
{
    if (context.Resource is not HttpContext http) return false;
    var grants = await http.RequestServices.GetRequiredService<Permissions>()
        .For(context.User.FindFirstValue(ClaimTypes.Role), http.RequestAborted);
    // 该策略只判断角色是否具备某种编辑能力，目标图的所有权/协作权限由 endpoint 再校验。
    return grants.Contains("diagram.edit_own") || grants.Contains("diagram.edit_shared");
}));

var app = builder.Build();
using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<FlowDb>();
    await DatabaseUpgrade.Initialize(db);
    await AccountEndpoints.Bootstrap(db, scope.ServiceProvider.GetRequiredService<IPasswordHasher<Account>>(), builder.Configuration);
}

app.UseExceptionHandler(pipe => pipe.Run(async ctx =>
{
    ctx.Response.StatusCode = 500;
    await ctx.Response.WriteAsJsonAsync(new { message = "系统暂时无法完成此操作，请稍后重试。" });
}));
var vendor = Path.Combine(app.Environment.ContentRootPath, "third-party", "drawio", "src", "main", "webapp");
if (!Directory.Exists(vendor)) throw new DirectoryNotFoundException("draw.io webapp is missing. See README.md.");
var adapter = Path.Combine(app.Environment.ContentRootPath, "Editor");
app.MapWhen(ctx => ctx.Connection.LocalPort == editorOrigin.Port, hostedEditor =>
{
    hostedEditor.UseAuthentication();
    hostedEditor.Use(async (ctx, next) =>
    {
        if (ctx.Request.Path.Equals("/index.html", StringComparison.OrdinalIgnoreCase) &&
            (ctx.Request.Query["embed"] != "1" || ctx.User.Identity?.IsAuthenticated != true))
        {
            ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
            ctx.Response.Headers.CacheControl = "no-store";
            return;
        }
        await next();
    });
    hostedEditor.Use(async (ctx, next) =>
    {
        var requestSite = RequestOrigin(ctx, siteOrigin, siteOrigin.Port);
        ctx.Response.Headers.ContentSecurityPolicy = $"default-src 'self' data: blob:; script-src 'self' 'unsafe-eval' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors {requestSite}; form-action 'none'; base-uri 'self'; object-src 'none'";
        ctx.Response.Headers["Referrer-Policy"] = "no-referrer";
        await next();
    });
    hostedEditor.Use(async (ctx, next) =>
    {
        if (ctx.Request.Path == "/workbench-origin.js")
        {
            var requestSite = RequestOrigin(ctx, siteOrigin, siteOrigin.Port);
            ctx.Response.ContentType = "text/javascript; charset=utf-8";
            await ctx.Response.WriteAsync($"export const siteOrigin = {JsonSerializer.Serialize(requestSite)};");
        }
        else await next();
    });
    hostedEditor.UseStaticFiles(new StaticFileOptions { FileProvider = new PhysicalFileProvider(adapter) });
    hostedEditor.UseStaticFiles(new StaticFileOptions { FileProvider = new PhysicalFileProvider(vendor) });
});

app.Use(async (ctx, next) =>
{
    var requestEditor = RequestOrigin(ctx, siteOrigin, editorOrigin.Port);
    ctx.Response.Headers.ContentSecurityPolicy = $"default-src 'self'; frame-src {requestEditor}; img-src 'self' data: blob:; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";
    ctx.Response.Headers["Referrer-Policy"] = "no-referrer";
    ctx.Response.Headers.XContentTypeOptions = "nosniff";
    if (ctx.Request.Path == "/" || ctx.Request.Path == "/app.js" || ctx.Request.Path == "/app.css")
        ctx.Response.Headers.CacheControl = "no-cache";
    if (ctx.Request.Path.StartsWithSegments("/api") || ctx.Request.Path.StartsWithSegments("/s"))
        ctx.Response.Headers.CacheControl = "no-store";
    await next();
});
app.UseStaticFiles();
app.UseAuthentication();
app.UseAuthorization();
app.MapGet("/", () => Results.File(Path.Combine(app.Environment.WebRootPath, "app-shell.html"), "text/html; charset=utf-8"))
    .AllowAnonymous();
app.MapGet("/editor-origin.js", (HttpContext ctx) =>
    Results.Text($"export const editorOrigin = {JsonSerializer.Serialize(RequestOrigin(ctx, siteOrigin, editorOrigin.Port))};", "text/javascript; charset=utf-8")).AllowAnonymous();
app.MapFallback(async (HttpContext ctx) =>
{
    if (ctx.Connection.LocalPort != siteOrigin.Port || ctx.Request.Path.StartsWithSegments("/api") ||
        ctx.Request.Path.StartsWithSegments("/s") || !HttpMethods.IsGet(ctx.Request.Method))
    {
        ctx.Response.StatusCode = StatusCodes.Status404NotFound;
        return;
    }

    ctx.Response.StatusCode = StatusCodes.Status404NotFound;
    ctx.Response.Headers.CacheControl = "no-store";
    ctx.Response.ContentType = "text/html; charset=utf-8";
    await ctx.Response.WriteAsync("""
        <!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="5;url=/"><title>页面不存在 · CloneProcessOn</title></head><body><main><h1>您当前的访问路径不存在</h1><p>请检查地址是否输入正确。5 秒后将自动返回主界面。</p><p><a href="/">立即返回主界面</a></p></main></body></html>
        """);
}).AllowAnonymous();
var api = app.MapGroup("/api").AddEndpointFilter(async (ctx, next) =>
{
    if (!HttpMethods.IsGet(ctx.HttpContext.Request.Method))
    {
        var antiforgery = ctx.HttpContext.RequestServices.GetRequiredService<Microsoft.AspNetCore.Antiforgery.IAntiforgery>();
        if (!await antiforgery.IsRequestValidAsync(ctx.HttpContext))
            return Results.Json(new { message = "页面验证已失效，请刷新后再试。" }, statusCode: 400);
    }
    var result = await next(ctx);
    if (!HttpMethods.IsGet(ctx.HttpContext.Request.Method) && ctx.HttpContext.User.Identity?.Name is { } actor &&
        ctx.HttpContext.GetEndpoint() is RouteEndpoint route &&
        result is IStatusCodeHttpResult { StatusCode: >= 200 and < 300 } status)
    {
        var request = ctx.HttpContext.Request;
        var db = ctx.HttpContext.RequestServices.GetRequiredService<FlowDb>();
        var target = ctx.HttpContext.Items["AuditTarget"]?.ToString()
            ?? request.RouteValues["id"]?.ToString() ?? request.RouteValues["role"]?.ToString()
            ?? route.RoutePattern.RawText ?? "/api";
        db.AuditEntries.Add(new AuditEntry
        {
            Actor = actor, Action = $"{request.Method} {route.RoutePattern.RawText}",
            Target = target, Status = status.StatusCode!.Value
        });
        await db.SaveChangesAsync(CancellationToken.None);
    }
    return result;
});
AccountEndpoints.Map(api);
DiagramEndpoints.Map(app, api);
AdminEndpoints.Map(api);
FolderEndpoints.Map(api);
await app.RunAsync();

static Uri Origin(string value)
{
    if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https") ||
        uri.AbsolutePath != "/" || uri.Query.Length != 0 || uri.Fragment.Length != 0 || uri.UserInfo.Length != 0)
        throw new InvalidOperationException("Hosting origins must be HTTP(S) addresses with no path.");
    return uri;
}

static bool SameHostOrLoopback(string left, string right) =>
    string.Equals(left, right, StringComparison.OrdinalIgnoreCase) || IsLoopback(left) && IsLoopback(right);

static bool IsLoopback(string host) => string.Equals(host, "localhost", StringComparison.OrdinalIgnoreCase) ||
    IPAddress.TryParse(host, out var address) && IPAddress.IsLoopback(address);

static string RequestOrigin(HttpContext ctx, Uri configuredOrigin, int port)
{
    var requestHost = ctx.Request.Host.Host;
    var host = SameHostOrLoopback(requestHost, configuredOrigin.Host) ? requestHost : configuredOrigin.Host;
    return new UriBuilder(configuredOrigin.Scheme, host, port).Uri.GetLeftPart(UriPartial.Authority);
}
