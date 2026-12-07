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

    public IQueryable<Diagram> Owned(Guid user) => db.Diagrams.Where(d => d.OwnerId == user);
    public IQueryable<Diagram> Active(Guid user) => Owned(user).Where(d => d.DeletedAt == null);

    public async Task<Diagram> Create(Guid user, string title, byte[]? xml, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var content = xml ?? Blank;
        var diagram = new Diagram
        {
            OwnerId = user, CreatorId = user, Title = title, Version = 1,
            Size = content.Length, CreatedAt = now, UpdatedAt = now
        };
        diagram.Versions.Add(new DiagramVersion { Number = 1, Xml = content, CreatedAt = now });
        db.Diagrams.Add(diagram);
        await db.SaveChangesAsync(ct);
        return diagram;
    }

    public async Task<long?> Save(Guid user, Guid id, long expected, byte[] xml, CancellationToken ct)
    {
        if (expected is < 1 or long.MaxValue) return null;

        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var now = DateTimeOffset.UtcNow;
        var next = expected + 1;
        var changed = await Active(user).Where(d => d.Id == id && d.Version == expected)
            .ExecuteUpdateAsync(set => set.SetProperty(d => d.Version, next)
                .SetProperty(d => d.Size, xml.Length).SetProperty(d => d.UpdatedAt, now), ct);
        if (changed == 0) return null;

        db.Versions.Add(new DiagramVersion { DiagramId = id, Number = next, Xml = xml, CreatedAt = now });
        await db.SaveChangesAsync(ct);
        await db.Versions.Where(v => v.DiagramId == id && v.Number <= next - 20).ExecuteDeleteAsync(ct);
        await tx.CommitAsync(ct);
        return next;
    }

    public Task<byte[]?> Read(Guid user, Guid id, long? number, CancellationToken ct) =>
        (from d in Active(user)
         join v in db.Versions on d.Id equals v.DiagramId
         where d.Id == id && v.Number == (number ?? d.Version)
         select v.Xml).SingleOrDefaultAsync(ct);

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

    public IQueryable<ShareLink> ValidShare(string token, DateTimeOffset now)
    {
        var hash = Hash(token);
        return db.Shares.Where(s => s.TokenHash == hash && s.RevokedAt == null &&
            (s.ExpiresAt == null || s.ExpiresAt > now) &&
            db.Diagrams.Any(d => d.Id == s.DiagramId && d.DeletedAt == null));
    }

    public async Task<SharedContent?> OpenShare(string token, CancellationToken ct)
    {
        var valid = ValidShare(token, DateTimeOffset.UtcNow);
        var data = await (from s in valid
                          join d in db.Diagrams on s.DiagramId equals d.Id
                          join v in db.Versions on new { DiagramId = d.Id, Number = d.Version }
                              equals new { v.DiagramId, v.Number }
                          select new SharedContent(d.Title, v.Xml)).AsNoTracking().SingleOrDefaultAsync(ct);
        if (data is null) return null;

        var counted = await ValidShare(token, DateTimeOffset.UtcNow)
            .ExecuteUpdateAsync(set => set.SetProperty(s => s.Visits, s => s.Visits + 1), ct);
        return counted == 1 ? data : null;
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
}
