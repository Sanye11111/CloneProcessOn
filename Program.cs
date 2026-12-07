using System.Security.Claims;
using CloneProcessOn.Application;
using CloneProcessOn.Domain;
using CloneProcessOn.Infrastructure;
using CloneProcessOn.Web;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.FileProviders;

var builder = WebApplication.CreateBuilder(args);
const string site = "http://localhost:5189";
const string editor = "http://127.0.0.1:5190";
builder.WebHost.UseUrls(site, editor);
builder.WebHost.ConfigureKestrel(server => server.Limits.MaxRequestBodySize = DiagramService.Limit + 65536);
builder.Services.AddDbContext<FlowDb>(db => db.UseSqlServer(builder.Configuration.GetConnectionString("Flowdesk")));
builder.Services.AddScoped<DiagramService>();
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
        if (hash is null || !await db.Sessions.AnyAsync(s => s.TokenHash == hash &&
            s.ExpiresAt > DateTimeOffset.UtcNow, context.HttpContext.RequestAborted))
            context.RejectPrincipal();
    };
    options.Events.OnRedirectToLogin = ctx =>
    {
        ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
        return Task.CompletedTask;
    };
    options.Events.OnRedirectToAccessDenied = ctx =>
    {
        ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
        return Task.CompletedTask;
    };
});
builder.Services.AddAuthorizationBuilder()
    .AddPolicy("diagram.create", p => p.RequireRole(Roles.User, Roles.Admin))
    .AddPolicy("diagram.edit_own", p => p.RequireRole(Roles.User, Roles.Admin))
    .AddPolicy("diagram.delete_own", p => p.RequireRole(Roles.User, Roles.Admin))
    .AddPolicy("diagram.restore", p => p.RequireRole(Roles.User))
    .AddPolicy("diagram.share", p => p.RequireRole(Roles.User))
    .AddPolicy("admin.metadata_view", p => p.RequireRole(Roles.Admin))
    .AddPolicy("admin.user_manage", p => p.RequireRole(Roles.Admin));

var app = builder.Build();
using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<FlowDb>();
    await db.Database.EnsureCreatedAsync();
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
app.MapWhen(ctx => ctx.Connection.LocalPort == 5190, hostedEditor =>
{
    hostedEditor.Use(async (ctx, next) =>
    {
        ctx.Response.Headers.ContentSecurityPolicy = $"default-src 'self' data: blob:; script-src 'self' 'unsafe-eval' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors {site}; form-action 'none'; base-uri 'self'; object-src 'none'";
        ctx.Response.Headers["Referrer-Policy"] = "no-referrer";
        await next();
    });
    hostedEditor.UseStaticFiles(new StaticFileOptions { FileProvider = new PhysicalFileProvider(adapter) });
    hostedEditor.UseStaticFiles(new StaticFileOptions { FileProvider = new PhysicalFileProvider(vendor) });
});

app.Use(async (ctx, next) =>
{
    ctx.Response.Headers.ContentSecurityPolicy = $"default-src 'self'; frame-src {editor}; img-src 'self' data: blob:; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";
    ctx.Response.Headers["Referrer-Policy"] = "no-referrer";
    ctx.Response.Headers.XContentTypeOptions = "nosniff";
    if (ctx.Request.Path.StartsWithSegments("/api") || ctx.Request.Path.StartsWithSegments("/s"))
        ctx.Response.Headers.CacheControl = "no-store";
    await next();
});
app.UseStaticFiles();
app.UseAuthentication();
app.UseAuthorization();
app.MapGet("/", () => Results.File(Path.Combine(app.Environment.WebRootPath, "app-shell.html"), "text/html; charset=utf-8"));
var api = app.MapGroup("/api").AddEndpointFilter(async (ctx, next) =>
{
    if (!HttpMethods.IsGet(ctx.HttpContext.Request.Method))
    {
        var antiforgery = ctx.HttpContext.RequestServices.GetRequiredService<Microsoft.AspNetCore.Antiforgery.IAntiforgery>();
        if (!await antiforgery.IsRequestValidAsync(ctx.HttpContext))
            return Results.Json(new { message = "页面验证已失效，请刷新后再试。" }, statusCode: 400);
    }
    return await next(ctx);
});
AccountEndpoints.Map(api);
DiagramEndpoints.Map(app, api);
await app.RunAsync();
