using System.Security.Claims;
using CloneProcessOn.Application;
using CloneProcessOn.Domain;
using CloneProcessOn.Infrastructure;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace CloneProcessOn.Web;

public static class AccountEndpoints
{
    /// <summary>登录成功后把账号角色放入认证 Cookie；后续 RBAC 策略从该角色 Claim 读取身份。</summary>
    public static void Map(RouteGroupBuilder api)
    {
        api.MapGet("/session", async (HttpContext ctx, IAntiforgery tokens, Permissions permissions, CancellationToken ct) => Results.Ok(new
        {
            csrf = tokens.GetAndStoreTokens(ctx).RequestToken,
            user = ctx.User.Identity?.Name,
            role = ctx.User.FindFirstValue(ClaimTypes.Role),
            permissions = await permissions.For(ctx.User.FindFirstValue(ClaimTypes.Role), ct)
        })).AllowAnonymous();

        api.MapPost("/login", async (Login input, HttpContext ctx, FlowDb db, IPasswordHasher<Account> passwords, CancellationToken ct) =>
        {
            var name = input.Name?.Trim();
            if (string.IsNullOrEmpty(name) || name.Length > 40 || input.Password is not { Length: > 0 and <= 128 })
                return Error("请输入有效的用户名和密码。", 400);

            var account = await db.Accounts.SingleOrDefaultAsync(a => a.NormalizedName == name.ToUpperInvariant(), ct);
            if (account is null || account.Disabled ||
                passwords.VerifyHashedPassword(account, account.PasswordHash, input.Password) == PasswordVerificationResult.Failed)
                return Error("用户名或密码不正确。", 401);

            var current = ctx.User.FindFirstValue("session");
            if (current is not null) await db.Sessions.Where(s => s.TokenHash == current).ExecuteDeleteAsync(ct);
            await db.Sessions.Where(s => s.ExpiresAt <= DateTimeOffset.UtcNow).ExecuteDeleteAsync(ct);
            var session = new Session
            {
                AccountId = account.Id, TokenHash = DiagramService.Hash(DiagramService.NewToken()),
                ExpiresAt = DateTimeOffset.UtcNow.AddHours(12)
            };
            db.Sessions.Add(session);
            db.AuditEntries.Add(new AuditEntry { Actor = account.Name, Action = "登录", Target = account.Id.ToString(), Status = 204 });
            await db.SaveChangesAsync(ct);
            var identity = new ClaimsIdentity([
                // NameIdentifier 用于资源所有权判断，Role 用于 RBAC 策略，session/credential 用于每请求会话校验。
                new Claim(ClaimTypes.NameIdentifier, account.Id.ToString()), new Claim(ClaimTypes.Name, account.Name),
                new Claim(ClaimTypes.Role, account.Role), new Claim("session", session.TokenHash),
                new Claim("credential", account.CredentialVersion.ToString())
            ], CookieAuthenticationDefaults.AuthenticationScheme);
            await ctx.SignInAsync(new ClaimsPrincipal(identity), new AuthenticationProperties { ExpiresUtc = session.ExpiresAt });
            return Results.NoContent();
        }).AllowAnonymous();

        api.MapPost("/register", async (Registration input, FlowDb db, IPasswordHasher<Account> passwords, CancellationToken ct) =>
        {
            var name = input.Name?.Trim();
            if (string.IsNullOrEmpty(name) || name.Length > 40)
                return Error("用户名须为 1 至 40 个字符。", 400);
            if (!ValidPassword(input.Password))
                return Error("密码须为 10 至 128 个字符。", 400);
            if (input.Password != input.ConfirmPassword)
                return Error("两次输入的密码不一致。", 400);

            var account = new Account { Name = name, NormalizedName = name.ToUpperInvariant(), Role = Roles.User };
            account.PasswordHash = passwords.HashPassword(account, input.Password!);
            db.Accounts.Add(account);
            try { await db.SaveChangesAsync(ct); }
            catch (DbUpdateException e) when (e.InnerException is Microsoft.Data.SqlClient.SqlException { Number: 2601 or 2627 })
            { return Error("该用户名已被注册，请换一个用户名。", 409); }
            return Results.NoContent();
        }).AllowAnonymous();

        api.MapPost("/logout", async (HttpContext ctx, FlowDb db, CancellationToken ct) =>
        {
            var hash = ctx.User.FindFirstValue("session");
            await db.Sessions.Where(s => s.TokenHash == hash).ExecuteDeleteAsync(ct);
            await ctx.SignOutAsync();
            return Results.NoContent();
        }).RequireAuthorization();

        api.MapPost("/password", async (PasswordChange input, HttpContext ctx, FlowDb db,
            IPasswordHasher<Account> passwords, CancellationToken ct) =>
        {
            if (input.Current is not { Length: > 0 and <= 128 } || !ValidPassword(input.Password))
                return Error("请输入当前密码，新密码须为 10 至 128 个字符。");
            if (input.Password != input.ConfirmPassword)
                return Error("两次输入的新密码不一致。");
            var user = await db.Accounts.FindAsync([UserId(ctx.User)], ct);
            if (user is null || passwords.VerifyHashedPassword(user, user.PasswordHash, input.Current) == PasswordVerificationResult.Failed)
                return Error("当前密码不正确。");
            var changed = await ChangePassword(db, passwords, user, input.Password!, ct);
            if (!changed) return Error("账号凭据已更新，请重新登录。", 409);
            await ctx.SignOutAsync();
            return Results.NoContent();
        }).RequireAuthorization();

        var accounts = api.MapGroup("/admin/users").RequireAuthorization("admin.user_manage");
        accounts.MapGet("", async (string? q, int? page, FlowDb db, CancellationToken ct) =>
        {
            var query = db.Accounts.AsNoTracking();
            if (!string.IsNullOrWhiteSpace(q)) query = query.Where(a => a.NormalizedName.Contains(q.Trim().ToUpper()));
            var total = await query.CountAsync(ct);
            var current = Page(page, total);
            var items = await query.OrderBy(a => a.NormalizedName).Skip((current - 1) * 20).Take(20)
                .Select(a => new { a.Id, a.Name, a.Role, a.Disabled }).ToListAsync(ct);
            return Results.Ok(new { items, total, page = current });
        });
        accounts.MapPost("", async (Login input, HttpContext ctx, FlowDb db, IPasswordHasher<Account> passwords, CancellationToken ct) =>
        {
            var name = input.Name?.Trim();
            if (string.IsNullOrEmpty(name) || name.Length > 40 || !ValidPassword(input.Password))
                return Error("用户名须为 1 至 40 个字符，密码须为 10 至 128 个字符。", 400);
            var user = new Account { Name = name, NormalizedName = name.ToUpperInvariant() };
            if (await db.Accounts.AnyAsync(a => a.NormalizedName == user.NormalizedName, ct))
                return Error("该用户名已存在。", 409);
            user.PasswordHash = passwords.HashPassword(user, input.Password!);
            db.Accounts.Add(user);
            try { await db.SaveChangesAsync(ct); }
            catch (DbUpdateException e) when (e.InnerException is Microsoft.Data.SqlClient.SqlException { Number: 2601 or 2627 })
            { return Error("该用户名已存在。", 409); }
            ctx.Items["AuditTarget"] = user.Id;
            return Results.NoContent();
        });
    }

    public static async Task Bootstrap(FlowDb db, IPasswordHasher<Account> passwords, IConfiguration config)
    {
        if (await db.Accounts.AnyAsync(u => u.Role == Roles.Admin)) return;
        var password = config["FLOWDESK_BOOTSTRAP_PASSWORD"];
        if (password is not { Length: >= 10 and <= 128 })
            throw new InvalidOperationException("Set FLOWDESK_BOOTSTRAP_PASSWORD (10–128 characters) for first launch. See README.md.");
        var admin = new Account { Name = "admin", NormalizedName = "ADMIN", Role = Roles.Admin };
        admin.PasswordHash = passwords.HashPassword(admin, password);
        db.Accounts.Add(admin);
        await db.SaveChangesAsync();
    }

    public static Guid UserId(ClaimsPrincipal user) => Guid.Parse(user.FindFirstValue(ClaimTypes.NameIdentifier)!);
    public static IResult Error(string message, int status = 400) => Results.Json(new { message }, statusCode: status);
    public static bool ValidPassword(string? value) => value is { Length: >= 10 and <= 128 };
    public static int Page(int? page, int total) => Math.Clamp(page ?? 1, 1, Math.Max(1, (total + 19) / 20));
    public static bool UniqueViolation(DbUpdateException error) =>
        error.InnerException is Microsoft.Data.SqlClient.SqlException { Number: 2601 or 2627 };

    public static async Task<bool> ChangePassword(FlowDb db, IPasswordHasher<Account> passwords, Account user,
        string password, CancellationToken ct)
    {
        var hash = passwords.HashPassword(user, password);
        var next = Guid.NewGuid();
        return await db.Accounts.Where(a => a.Id == user.Id && a.CredentialVersion == user.CredentialVersion)
            .ExecuteUpdateAsync(set => set.SetProperty(a => a.PasswordHash, hash)
                .SetProperty(a => a.CredentialVersion, next), ct) == 1;
    }

    private sealed record Login(string? Name, string? Password);
    private sealed record Registration(string? Name, string? Password, string? ConfirmPassword);
    private sealed record PasswordChange(string? Current, string? Password, string? ConfirmPassword);
}
