using CloneProcessOn.Domain;
using CloneProcessOn.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace CloneProcessOn.Application;

public sealed class Permissions(FlowDb db)
{
    public static readonly IReadOnlyDictionary<string, string[]> Matrix = new Dictionary<string, string[]>
    {
        [Roles.Guest] = ["diagram.view_shared"],
        [Roles.User] = ["diagram.create", "diagram.edit_own", "diagram.delete_own", "diagram.share",
            "diagram.transfer", "diagram.restore", "diagram.edit_shared"],
        [Roles.Admin] = ["diagram.create", "diagram.edit_own", "diagram.delete_own", "admin.user_manage",
            "admin.metadata_view", "admin.log_view"]
    };

    private readonly Dictionary<string, HashSet<string>> effective = new();

    public async Task<HashSet<string>> For(string? role, CancellationToken ct)
    {
        if (role is null || !Matrix.TryGetValue(role, out var granted)) return [];
        if (effective.TryGetValue(role, out var cached)) return cached;
        var revoked = await db.DisabledPermissions.Where(p => p.Role == role)
            .Select(p => p.Permission).ToListAsync(ct);
        return effective[role] = granted.Except(revoked).ToHashSet();
    }
}
