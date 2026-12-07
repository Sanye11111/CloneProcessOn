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
    }
}
