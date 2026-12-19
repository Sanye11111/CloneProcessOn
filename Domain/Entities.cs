namespace CloneProcessOn.Domain;

public static class Roles
{
    // RBAC 使用的内置角色标识。角色标识写入登录 Claims，并作为 Permissions.Matrix 的键。
    public const string Guest = "Guest";
    public const string User = "User";
    public const string Admin = "Admin";
}

public sealed class Account
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public required string Name { get; set; }
    public required string NormalizedName { get; set; }
    public string PasswordHash { get; set; } = "";
    // 一个账号只持有一个角色；登录时复制到 ClaimTypes.Role 供授权策略读取。
    public string Role { get; set; } = Roles.User;
    public bool Disabled { get; set; }
    public Guid CredentialVersion { get; set; }
}

public sealed class Session
{
    public required string TokenHash { get; set; }
    public Guid AccountId { get; set; }
    public Account Account { get; set; } = null!;
    public DateTimeOffset ExpiresAt { get; set; }
}

public sealed class Diagram
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid OwnerId { get; set; }
    public Guid CreatorId { get; set; }
    public Account Creator { get; set; } = null!;
    public Guid? FolderId { get; set; }
    public Folder? Folder { get; set; }
    public required string Title { get; set; }
    public long Version { get; set; }
    public int Size { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public List<DiagramVersion> Versions { get; } = [];
    public ShareLink? Share { get; set; }
    public List<Collaborator> Collaborators { get; } = [];
}

public sealed class Folder
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid OwnerId { get; set; }
    public required string Name { get; set; }
}

public sealed class Collaborator
{
    public Guid DiagramId { get; set; }
    public Guid AccountId { get; set; }
    public Account Account { get; set; } = null!;
    public bool CanEdit { get; set; }
}

public sealed class DiagramFavorite
{
    public Guid DiagramId { get; set; }
    public Guid AccountId { get; set; }
}

public sealed class DisabledPermission
{
    public required string Role { get; set; }
    public required string Permission { get; set; }
}

public sealed class EnabledPermission
{
    public required string Role { get; set; }
    public required string Permission { get; set; }
}

public sealed class AuditEntry
{
    public long Id { get; set; }
    public string Actor { get; set; } = "";
    public required string Action { get; set; }
    public required string Target { get; set; }
    public DateTimeOffset OccurredAt { get; set; } = DateTimeOffset.UtcNow;
    public int Status { get; set; }
}

public sealed class DiagramVersion
{
    public Guid DiagramId { get; set; }
    public long Number { get; set; }
    public required byte[] Xml { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

public sealed class ShareLink
{
    public Guid DiagramId { get; set; }
    public required string TokenHash { get; set; }
    public DateTimeOffset? ExpiresAt { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }
    public long Visits { get; set; }
}
