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
    public static void Map(RouteGroupBuilder api)
    {
        api.MapGet("/session", (HttpContext ctx, IAntiforgery tokens) => Results.Ok(new
        {
            csrf = tokens.GetAndStoreTokens(ctx).RequestToken,
            user = ctx.User.Identity?.Name,
            role = ctx.User.FindFirstValue(ClaimTypes.Role)
        }));

        api.MapPost("/login", async (Login input, HttpContext ctx, FlowDb db, IPasswordHasher<Account> passwords, CancellationToken ct) =>
        {
            var name = input.Name?.Trim();
            if (string.IsNullOrEmpty(name) || name.Length > 40 || input.Password is not { Length: > 0 and <= 128 })
                return Error("请输入有效的用户名和密码。", 400);

            var account = await db.Accounts.SingleOrDefaultAsync(a => a.NormalizedName == name.ToUpperInvariant(), ct);
            if (account is null || passwords.VerifyHashedPassword(account, account.PasswordHash, input.Password) == PasswordVerificationResult.Failed)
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
            await db.SaveChangesAsync(ct);
            var identity = new ClaimsIdentity([
                new Claim(ClaimTypes.NameIdentifier, account.Id.ToString()), new Claim(ClaimTypes.Name, account.Name),
                new Claim(ClaimTypes.Role, account.Role), new Claim("session", session.TokenHash)
            ], CookieAuthenticationDefaults.AuthenticationScheme);
            await ctx.SignInAsync(new ClaimsPrincipal(identity), new AuthenticationProperties { ExpiresUtc = session.ExpiresAt });
            return Results.NoContent();
        });

        api.MapPost("/logout", async (HttpContext ctx, FlowDb db, CancellationToken ct) =>
        {
            var hash = ctx.User.FindFirstValue("session");
            await db.Sessions.Where(s => s.TokenHash == hash).ExecuteDeleteAsync(ct);
            await ctx.SignOutAsync();
            return Results.NoContent();
        }).RequireAuthorization();

        var accounts = api.MapGroup("/admin/users").RequireAuthorization("admin.user_manage");
        accounts.MapGet("", async (FlowDb db, CancellationToken ct) => Results.Ok(await db.Accounts
            .OrderBy(a => a.NormalizedName).Select(a => new { a.Name, a.Role }).Take(200).ToListAsync(ct)));
        accounts.MapPost("", async (Login input, FlowDb db, IPasswordHasher<Account> passwords, CancellationToken ct) =>
        {
            var name = input.Name?.Trim();
            if (string.IsNullOrEmpty(name) || name.Length > 40 || input.Password is not { Length: >= 10 and <= 128 })
                return Error("用户名须为 1 至 40 个字符，密码须为 10 至 128 个字符。", 400);
            var user = new Account { Name = name, NormalizedName = name.ToUpperInvariant() };
            if (await db.Accounts.AnyAsync(a => a.NormalizedName == user.NormalizedName, ct))
                return Error("该用户名已存在。", 409);
            user.PasswordHash = passwords.HashPassword(user, input.Password);
            db.Accounts.Add(user);
            try { await db.SaveChangesAsync(ct); }
            catch (DbUpdateException e) when (e.InnerException is Microsoft.Data.SqlClient.SqlException { Number: 2601 or 2627 })
            { return Error("该用户名已存在。", 409); }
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
    private sealed record Login(string? Name, string? Password);
}
