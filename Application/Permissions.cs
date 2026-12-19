using CloneProcessOn.Domain;
using CloneProcessOn.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace CloneProcessOn.Application;

/// <summary>
/// RBAC 权限服务：Matrix 定义每个内置角色的权限上限，For 返回扣除已禁用权限后的有效权限。
/// </summary>
public sealed class Permissions(FlowDb db)
{
    public static readonly string[] All =
    [
        "diagram.view_shared", "diagram.create", "diagram.edit_own", "diagram.delete_own",
        "diagram.share", "diagram.transfer", "diagram.restore", "diagram.edit_shared",
        "admin.user_manage", "admin.metadata_view", "admin.log_view"
    ];

    // 默认角色-权限关系。管理员可在此基础上为角色增加或撤销 All 中列出的权限。
    public static readonly IReadOnlyDictionary<string, string[]> Matrix = new Dictionary<string, string[]>
    {
        [Roles.Guest] = ["diagram.view_shared"],
        [Roles.User] = ["diagram.create", "diagram.edit_own", "diagram.delete_own", "diagram.share",
            "diagram.transfer", "diagram.restore", "diagram.edit_shared"],
        [Roles.Admin] = ["diagram.create", "diagram.edit_own", "diagram.delete_own", "admin.user_manage",
            "admin.metadata_view", "admin.log_view"]
    };

    private readonly Dictionary<string, HashSet<string>> effective = new();

    /// <summary>按登录角色解析当前有效权限，供 ASP.NET Core 授权策略和业务端点复用。</summary>
    public async Task<HashSet<string>> For(string? role, CancellationToken ct)
    {
        if (role is null || !Matrix.TryGetValue(role, out var granted)) return [];
        if (effective.TryGetValue(role, out var cached)) return cached;
        var revoked = await db.DisabledPermissions.Where(p => p.Role == role)
            .Select(p => p.Permission).ToListAsync(ct);
        var explicitlyEnabled = await db.EnabledPermissions.Where(p => p.Role == role)
            .Select(p => p.Permission).ToListAsync(ct);
        return effective[role] = granted.Except(revoked).Concat(explicitlyEnabled).ToHashSet();
    }
}
