using System.Security.Cryptography;
using System.Text;
using CloneProcessOn.Domain;
using CloneProcessOn.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace CloneProcessOn.Application;

public sealed class DiagramService(FlowDb db)
{
    public const int Limit = 5 * 1024 * 1024;
    private static readonly byte[] Blank = Encoding.UTF8.GetBytes("<mxGraphModel><root><mxCell id=\"0\"/><mxCell id=\"1\" parent=\"0\"/></root></mxGraphModel>");

    // 资源级授权查询：不能仅因角色有权限就操作任意图，查询始终绑定当前所有者。
    public IQueryable<Diagram> Owned(Guid user) => db.Diagrams.Where(d => d.OwnerId == user);
    public IQueryable<Diagram> Active(Guid user) => Owned(user).Where(d => d.DeletedAt == null);

    public IQueryable<Diagram> Accessible(Guid user, bool own, bool shared, bool edit) =>
        db.Diagrams.Where(d => d.DeletedAt == null && (own && d.OwnerId == user ||
            shared && d.Collaborators.Any(c => c.AccountId == user && (!edit || c.CanEdit))));

    public async Task<Diagram?> Create(Guid user, string title, byte[]? xml, CancellationToken ct, Guid? folderId = null)
    {
        await using var tx = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, ct);
        if (!await FolderIsOwned(user, folderId, ct)) return null;
        var now = DateTimeOffset.UtcNow;
        var content = xml ?? Blank;
        var diagram = new Diagram
        {
            OwnerId = user, CreatorId = user, Title = title, Version = 1, FolderId = folderId,
            Size = content.Length, CreatedAt = now, UpdatedAt = now
        };
        diagram.Versions.Add(new DiagramVersion { Number = 1, Xml = content, CreatedAt = now });
        db.Diagrams.Add(diagram);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return diagram;
    }

    public async Task<long?> Save(IQueryable<Diagram> editable, Guid id, long expected, byte[] xml, CancellationToken ct)
    {
        if (expected is < 1 or long.MaxValue) return null;

        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var now = DateTimeOffset.UtcNow;
        var next = expected + 1;
        var changed = await editable.Where(d => d.Id == id && d.Version == expected)
            .ExecuteUpdateAsync(set => set.SetProperty(d => d.Version, next)
                .SetProperty(d => d.Size, xml.Length).SetProperty(d => d.UpdatedAt, now), ct);
        if (changed == 0) return null;

        db.Versions.Add(new DiagramVersion { DiagramId = id, Number = next, Xml = xml, CreatedAt = now });
        await db.SaveChangesAsync(ct);
        await db.Versions.Where(v => v.DiagramId == id && v.Number <= next - 20).ExecuteDeleteAsync(ct);
        await tx.CommitAsync(ct);
        return next;
    }

    public async Task<byte[]?> Read(IQueryable<Diagram> readable, Guid id, long? number, CancellationToken ct) =>
        (await ReadSnapshot(readable, id, number, ct))?.Xml;

    public Task<Snapshot?> ReadSnapshot(IQueryable<Diagram> readable, Guid id, long? number, CancellationToken ct) =>
        (from d in readable
         join v in db.Versions on d.Id equals v.DiagramId
         where d.Id == id && v.Number == (number ?? d.Version)
         select new Snapshot(d.Title, v.Number, v.Xml)).SingleOrDefaultAsync(ct);

    public async Task<bool> Move(Guid user, Guid id, Guid? folderId, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, ct);
        if (!await FolderIsOwned(user, folderId, ct)) return false;
        var changed = await Active(user).Where(d => d.Id == id)
            .ExecuteUpdateAsync(set => set.SetProperty(d => d.FolderId, folderId)
                .SetProperty(d => d.UpdatedAt, DateTimeOffset.UtcNow), ct);
        await tx.CommitAsync(ct);
        return changed == 1;
    }

    private async Task<bool> FolderIsOwned(Guid user, Guid? folder, CancellationToken ct) =>
        folder is null || await db.Folders.AnyAsync(f => f.Id == folder && f.OwnerId == user, ct);

    public async Task<string?> Share(Guid user, Guid id, DateTimeOffset? expires, CancellationToken ct)
    {
        var token = NewToken();
        var hash = Hash(token);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        // All operations changing share state acquire the owning diagram row first.
        var locked = await Active(user).Where(d => d.Id == id)
            .ExecuteUpdateAsync(set => set.SetProperty(d => d.UpdatedAt, d => d.UpdatedAt), ct);
        if (locked == 0) return null;

        var link = await db.Shares.FindAsync([id], ct);
        if (link is null) db.Shares.Add(new ShareLink { DiagramId = id, TokenHash = hash, ExpiresAt = expires });
        else
        {
            link.TokenHash = hash;
            link.ExpiresAt = expires;
            link.RevokedAt = null;
            link.Visits = 0;
        }
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return token;
    }

    public async Task<bool> Revoke(Guid user, Guid id, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var locked = await Active(user).Where(d => d.Id == id)
            .ExecuteUpdateAsync(set => set.SetProperty(d => d.UpdatedAt, d => d.UpdatedAt), ct);
        if (locked == 0) return false;
        await RevokeByDiagram(id, ct);
        await tx.CommitAsync(ct);
        return true;
    }

    public async Task<bool> Trash(Guid user, Guid id, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var now = DateTimeOffset.UtcNow;
        var changed = await Active(user).Where(d => d.Id == id)
            .ExecuteUpdateAsync(set => set.SetProperty(d => d.DeletedAt, now), ct);
        if (changed == 0) return false;
        await RevokeByDiagram(id, ct);
        await tx.CommitAsync(ct);
        return true;
    }

    public async Task<int> TrashMany(Guid user, IReadOnlyCollection<Guid> ids, CancellationToken ct)
    {
        if (ids.Count == 0) return 0;
        await using var tx = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, ct);
        var now = DateTimeOffset.UtcNow;
        var ownedIds = await Active(user).Where(d => ids.Contains(d.Id))
            .Select(d => d.Id).ToArrayAsync(ct);
        if (ownedIds.Length == 0) return 0;
        var changed = await Active(user).Where(d => ownedIds.Contains(d.Id))
            .ExecuteUpdateAsync(set => set.SetProperty(d => d.DeletedAt, now), ct);
        await db.Shares.Where(s => ownedIds.Contains(s.DiagramId) && s.RevokedAt == null)
            .ExecuteUpdateAsync(set => set.SetProperty(s => s.RevokedAt, now), ct);
        await tx.CommitAsync(ct);
        return changed;
    }

    private IQueryable<ShareLink> ValidToken(string token, DateTimeOffset now)
    {
        var hash = Hash(token);
        return db.Shares.Where(s => s.TokenHash == hash && s.RevokedAt == null &&
            (s.ExpiresAt == null || s.ExpiresAt > now));
    }

    public IQueryable<ShareLink> ValidShare(string token, DateTimeOffset now) =>
        ValidToken(token, now).Where(s => db.Diagrams.Any(d => d.Id == s.DiagramId && d.DeletedAt == null));

    public async Task<SharedContent?> OpenShare(string token, CancellationToken ct)
    {
        var valid = ValidShare(token, DateTimeOffset.UtcNow);
        var data = await (from s in valid
                          join d in db.Diagrams on s.DiagramId equals d.Id
                          join v in db.Versions on new { DiagramId = d.Id, Number = d.Version }
                              equals new { v.DiagramId, v.Number }
                          select new SharedContent(d.Title, v.Xml)).AsNoTracking().SingleOrDefaultAsync(ct);
        if (data is null) return null;

        // Moving a diagram to the trash revokes its link in the same transaction.
        var counted = await ValidToken(token, DateTimeOffset.UtcNow)
            .ExecuteUpdateAsync(set => set.SetProperty(s => s.Visits, s => s.Visits + 1), ct);
        return counted == 1 ? data : null;
    }

    public async Task<AccessChange> ChangeAccess(Guid owner, Guid id, string name, bool? edit, bool transfer, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var diagram = Active(owner).Where(d => d.Id == id);
        var locked = await diagram.ExecuteUpdateAsync(set => set.SetProperty(d => d.UpdatedAt, d => d.UpdatedAt), ct);
        if (locked == 0) return AccessChange.Missing;

        var normalized = name.ToUpperInvariant();
        var account = await db.Accounts.SingleOrDefaultAsync(a => a.NormalizedName == normalized, ct);
        if (account is null || account.Id == owner || ((edit.HasValue || transfer) &&
            (account.Disabled || account.Role != Roles.User))) return AccessChange.InvalidUser;

        var existing = await db.Collaborators.FindAsync([id, account.Id], ct);
        if (transfer)
        {
            if (existing is not null) db.Collaborators.Remove(existing);
            db.Collaborators.Add(new Collaborator { DiagramId = id, AccountId = owner, CanEdit = true });
            await diagram.ExecuteUpdateAsync(set => set.SetProperty(d => d.OwnerId, account.Id)
                .SetProperty(d => d.FolderId, (Guid?)null).SetProperty(d => d.UpdatedAt, DateTimeOffset.UtcNow), ct);
            await RevokeByDiagram(id, ct);
        }
        else if (!edit.HasValue)
        {
            if (existing is not null) db.Collaborators.Remove(existing);
        }
        else if (existing is null)
            db.Collaborators.Add(new Collaborator { DiagramId = id, AccountId = account.Id, CanEdit = edit.Value });
        else
            existing.CanEdit = edit.Value;

        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return AccessChange.Success;
    }

    private Task<int> RevokeByDiagram(Guid id, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        return db.Shares.Where(s => s.DiagramId == id && s.RevokedAt == null)
            .ExecuteUpdateAsync(set => set.SetProperty(s => s.RevokedAt, now), ct);
    }

    public static string NewToken() => Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
    public static string Hash(string token) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token)));
    public static bool TokenShape(string token) => token.Length == 64 && token.All(char.IsAsciiHexDigit);
    public sealed record SharedContent(string Title, byte[] Xml);
    public sealed record Snapshot(string Title, long Number, byte[] Xml);
    public enum AccessChange { Success, Missing, InvalidUser }
}
