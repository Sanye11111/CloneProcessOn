using CloneProcessOn.Application;
using CloneProcessOn.Domain;
using CloneProcessOn.Infrastructure;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using static CloneProcessOn.Web.AccountEndpoints;

namespace CloneProcessOn.Web;

public static class AdminEndpoints
{
    public static void Map(RouteGroupBuilder api)
    {
        var users = api.MapGroup("/admin/users/{id:guid}").RequireAuthorization("admin.user_manage");
        users.MapPut("/state", async (Guid id, AccountState input, HttpContext ctx, FlowDb db, CancellationToken ct) =>
        {
            if (input.Role is not (Roles.User or Roles.Admin)) return Error("请选择已有角色。");
            if (id == UserId(ctx.User)) return Error("不能停用当前账号或更改自己的角色。");
            await using var tx = await db.Database.BeginTransactionAsync(ct);
            await db.Database.ExecuteSqlRawAsync("""
                DECLARE @lock int;
                EXEC @lock = sp_getapplock @Resource = 'CloneProcessOn.AccountState',
                    @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 15000;
                IF @lock < 0 THROW 51000, 'Unable to lock account state.', 1;
                """, ct);
            var credential = Guid.NewGuid();
            var updated = await db.Accounts.Where(a => a.Id == id && (a.Role != input.Role || a.Disabled != input.Disabled))
                .ExecuteUpdateAsync(set => set.SetProperty(a => a.Role, input.Role!)
                    .SetProperty(a => a.Disabled, input.Disabled).SetProperty(a => a.CredentialVersion, credential), ct);
            var exists = updated > 0 || await db.Accounts.AnyAsync(a => a.Id == id, ct);
            await tx.CommitAsync(ct);
            return exists ? Results.NoContent() : Error("用户不存在。", 404);
        });
        users.MapPost("/reset-password", async (Guid id, PasswordInput input, IPasswordHasher<Account> passwords,
            FlowDb db, CancellationToken ct) =>
        {
            if (!ValidPassword(input.Password)) return Error("新密码须为 10 至 128 个字符。");
            var account = await db.Accounts.FindAsync([id], ct);
            if (account is null) return Error("用户不存在。", 404);
            return await ChangePassword(db, passwords, account, input.Password!, ct)
                ? Results.NoContent() : Error("账号已被更新，请刷新后重试。", 409);
        });

        // 角色配置保留给 Admin 身份，避免关闭 admin.user_manage 后失去恢复权限矩阵的入口。
        var roles = api.MapGroup("/admin/roles").RequireAuthorization(p => p.RequireRole(Roles.Admin));
        roles.MapGet("", async (Permissions permissions, CancellationToken ct) =>
        {
            var rows = new List<object>();
            foreach (var role in Permissions.Matrix.Keys)
                rows.Add(new { role, enabled = await permissions.For(role, ct) });
            return Results.Ok(new { permissions = Permissions.All, roles = rows });
        });
        roles.MapPut("/{role}", async (string role, RoleInput input, FlowDb db, CancellationToken ct) =>
        {
            if (!Permissions.Matrix.ContainsKey(role) || input.Enabled is null ||
                input.Enabled.Except(Permissions.All).Any()) return Error("请选择已有角色和权限点。");
            var defaults = Permissions.Matrix[role].ToHashSet();
            var enabled = input.Enabled.Distinct().ToHashSet();
            await using var tx = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable, ct);
            await db.DisabledPermissions.Where(p => p.Role == role).ExecuteDeleteAsync(ct);
            await db.EnabledPermissions.Where(p => p.Role == role).ExecuteDeleteAsync(ct);
            db.DisabledPermissions.AddRange(defaults.Except(enabled)
                .Select(p => new DisabledPermission { Role = role, Permission = p }));
            db.EnabledPermissions.AddRange(enabled.Except(defaults)
                .Select(p => new EnabledPermission { Role = role, Permission = p }));
            await db.SaveChangesAsync(ct);
            await tx.CommitAsync(ct);
            return Results.NoContent();
        });

        api.MapGet("/admin/logs", async (string? actor, string? target, DateTimeOffset? from, DateTimeOffset? to,
            int? page, FlowDb db, CancellationToken ct) =>
        {
            if (from > to) return Error("起始时间须早于结束时间。");
            var query = db.AuditEntries.AsNoTracking();
            if (!string.IsNullOrWhiteSpace(actor)) query = query.Where(a => a.Actor.Contains(actor.Trim()));
            var diagramIds = Array.Empty<Guid>();
            if (!string.IsNullOrWhiteSpace(target))
            {
                var term = target.Trim();
                diagramIds = await db.Diagrams.AsNoTracking().Where(d => d.Title.Contains(term))
                    .Select(d => d.Id).ToArrayAsync(ct);
                var targetIds = diagramIds.Select(id => id.ToString()).ToArray();
                query = query.Where(a => a.Target.Contains(term) || targetIds.Contains(a.Target));
            }
            if (from.HasValue) query = query.Where(a => a.OccurredAt >= from);
            if (to.HasValue) query = query.Where(a => a.OccurredAt < to);
            var total = await query.CountAsync(ct);
            var current = Page(page, total);
            var items = await query.OrderByDescending(a => a.Id).Skip((current - 1) * 20).Take(20).ToListAsync(ct);
            var diagramTargetIds = items.Select(item => Guid.TryParse(item.Target, out var id) ? id : Guid.Empty)
                .Where(id => id != Guid.Empty).Distinct().ToArray();
            var diagramNames = await db.Diagrams.AsNoTracking().Where(d => diagramTargetIds.Contains(d.Id))
                .Select(d => new { d.Id, d.Title }).ToDictionaryAsync(d => d.Id, d => d.Title, ct);
            var displayItems = items.Select(item => new
            {
                item.Id, item.Actor, item.Action,
                target = Guid.TryParse(item.Target, out var id) && diagramNames.TryGetValue(id, out var title)
                    ? title : item.Target,
                item.OccurredAt, item.Status
            });
            return Results.Ok(new { items = displayItems, total, page = current });
        }).RequireAuthorization("admin.log_view");
    }

    private sealed record AccountState(string? Role, bool Disabled);
    private sealed record PasswordInput(string? Password);
    private sealed record RoleInput(string[]? Enabled);
}
