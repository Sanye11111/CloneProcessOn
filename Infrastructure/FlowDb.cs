using CloneProcessOn.Domain;
using Microsoft.EntityFrameworkCore;

namespace CloneProcessOn.Infrastructure;

public sealed class FlowDb(DbContextOptions<FlowDb> options) : DbContext(options)
{
    public DbSet<Account> Accounts => Set<Account>();
    public DbSet<Session> Sessions => Set<Session>();
    public DbSet<Diagram> Diagrams => Set<Diagram>();
    public DbSet<DiagramVersion> Versions => Set<DiagramVersion>();
    public DbSet<ShareLink> Shares => Set<ShareLink>();
    public DbSet<Folder> Folders => Set<Folder>();
    public DbSet<Collaborator> Collaborators => Set<Collaborator>();
    public DbSet<DiagramFavorite> DiagramFavorites => Set<DiagramFavorite>();
    public DbSet<DisabledPermission> DisabledPermissions => Set<DisabledPermission>();
    public DbSet<EnabledPermission> EnabledPermissions => Set<EnabledPermission>();
    public DbSet<AuditEntry> AuditEntries => Set<AuditEntry>();

    protected override void OnModelCreating(ModelBuilder model)
    {
        model.Entity<Account>().HasIndex(a => a.NormalizedName).IsUnique();
        model.Entity<Account>().Property(a => a.NormalizedName).HasMaxLength(40);
        model.Entity<Account>().Property(a => a.Name).HasMaxLength(40);
        model.Entity<Account>().Property(a => a.Role).HasMaxLength(12);
        model.Entity<Session>().HasKey(s => s.TokenHash);
        model.Entity<Session>().Property(s => s.TokenHash).HasMaxLength(64).IsUnicode(false);
        model.Entity<Session>().HasIndex(s => s.ExpiresAt);
        model.Entity<Diagram>().Property(d => d.Title).HasMaxLength(100);
        model.Entity<Diagram>().HasIndex(d => new { d.OwnerId, d.DeletedAt, d.UpdatedAt });
        model.Entity<Diagram>().HasIndex(d => d.DeletedAt).HasFilter("[DeletedAt] IS NOT NULL");
        model.Entity<Diagram>().HasOne<Account>().WithMany().HasForeignKey(d => d.OwnerId)
            .OnDelete(DeleteBehavior.Restrict);
        model.Entity<Diagram>().HasOne(d => d.Creator).WithMany().HasForeignKey(d => d.CreatorId)
            .OnDelete(DeleteBehavior.Restrict);
        model.Entity<DiagramVersion>().HasKey(v => new { v.DiagramId, v.Number });
        model.Entity<DiagramVersion>().Property(v => v.Xml).HasColumnType("varbinary(max)");
        model.Entity<ShareLink>().HasKey(s => s.DiagramId);
        model.Entity<ShareLink>().Property(s => s.TokenHash).HasMaxLength(64).IsUnicode(false);
        model.Entity<ShareLink>().HasIndex(s => s.TokenHash).IsUnique();
        model.Entity<Diagram>().HasOne(d => d.Share).WithOne().HasForeignKey<ShareLink>(s => s.DiagramId);
        model.Entity<Diagram>().HasOne(d => d.Folder).WithMany().HasForeignKey(d => d.FolderId)
            .OnDelete(DeleteBehavior.SetNull);
        model.Entity<Folder>().Property(f => f.Name).HasMaxLength(100);
        model.Entity<Folder>().HasIndex(f => new { f.OwnerId, f.Name }).IsUnique();
        model.Entity<Folder>().HasOne<Account>().WithMany().HasForeignKey(f => f.OwnerId)
            .OnDelete(DeleteBehavior.Restrict);
        model.Entity<Collaborator>().HasKey(c => new { c.DiagramId, c.AccountId });
        model.Entity<Collaborator>().HasOne(c => c.Account).WithMany().HasForeignKey(c => c.AccountId)
            .OnDelete(DeleteBehavior.Restrict);
        model.Entity<DiagramFavorite>().HasKey(f => new { f.AccountId, f.DiagramId });
        model.Entity<DiagramFavorite>().HasOne<Diagram>().WithMany().HasForeignKey(f => f.DiagramId)
            .OnDelete(DeleteBehavior.Cascade);
        model.Entity<DiagramFavorite>().HasOne<Account>().WithMany().HasForeignKey(f => f.AccountId)
            .OnDelete(DeleteBehavior.Cascade);
        model.Entity<DisabledPermission>().HasKey(p => new { p.Role, p.Permission });
        model.Entity<DisabledPermission>().Property(p => p.Role).HasMaxLength(12);
        model.Entity<DisabledPermission>().Property(p => p.Permission).HasMaxLength(64);
        model.Entity<EnabledPermission>().HasKey(p => new { p.Role, p.Permission });
        model.Entity<EnabledPermission>().Property(p => p.Role).HasMaxLength(12);
        model.Entity<EnabledPermission>().Property(p => p.Permission).HasMaxLength(64);
        model.Entity<AuditEntry>().Property(a => a.Actor).HasMaxLength(40);
        model.Entity<AuditEntry>().Property(a => a.Action).HasMaxLength(150);
        model.Entity<AuditEntry>().Property(a => a.Target).HasMaxLength(150);
        model.Entity<AuditEntry>().HasIndex(a => a.OccurredAt);
        model.Entity<AuditEntry>().HasIndex(a => new { a.Actor, a.OccurredAt });
        model.Entity<AuditEntry>().HasIndex(a => new { a.Target, a.OccurredAt });
    }
}
