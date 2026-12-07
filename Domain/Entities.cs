namespace CloneProcessOn.Domain;

public static class Roles
{
    public const string User = "User";
    public const string Admin = "Admin";
}

public sealed class Account
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public required string Name { get; set; }
    public required string NormalizedName { get; set; }
    public string PasswordHash { get; set; } = "";
    public string Role { get; set; } = Roles.User;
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
    public required string Title { get; set; }
    public long Version { get; set; }
    public int Size { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public List<DiagramVersion> Versions { get; } = [];
    public ShareLink? Share { get; set; }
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
