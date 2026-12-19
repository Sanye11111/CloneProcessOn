using Microsoft.EntityFrameworkCore;

namespace CloneProcessOn.Infrastructure;

public static class DatabaseUpgrade
{
    public static async Task Initialize(FlowDb db)
    {
        await db.Database.EnsureCreatedAsync();
        await using var tx = await db.Database.BeginTransactionAsync();
        // Initial releases used EnsureCreated. Apply only additive changes to those databases.
        await db.Database.ExecuteSqlRawAsync("""
            DECLARE @lock int;
            EXEC @lock = sp_getapplock @Resource = 'CloneProcessOn.Schema', @LockMode = 'Exclusive',
                @LockOwner = 'Transaction', @LockTimeout = 15000;
            IF @lock < 0 THROW 51000, 'Unable to lock the database schema.', 1;
            IF COL_LENGTH('dbo.Accounts', 'Disabled') IS NULL
                ALTER TABLE dbo.Accounts ADD Disabled bit NOT NULL DEFAULT (0);
            IF COL_LENGTH('dbo.Accounts', 'CredentialVersion') IS NULL
                ALTER TABLE dbo.Accounts ADD CredentialVersion uniqueidentifier NOT NULL
                    DEFAULT ('00000000-0000-0000-0000-000000000000');
            IF OBJECT_ID('dbo.Folders', 'U') IS NULL
            BEGIN
                CREATE TABLE dbo.Folders (
                    Id uniqueidentifier NOT NULL PRIMARY KEY,
                    OwnerId uniqueidentifier NOT NULL REFERENCES dbo.Accounts(Id),
                    Name nvarchar(100) NOT NULL
                );
                CREATE UNIQUE INDEX IX_Folders_OwnerId_Name ON dbo.Folders(OwnerId, Name);
            END;
            IF COL_LENGTH('dbo.Diagrams', 'FolderId') IS NULL
            BEGIN
                ALTER TABLE dbo.Diagrams ADD FolderId uniqueidentifier NULL
                    REFERENCES dbo.Folders(Id) ON DELETE SET NULL;
                EXEC ('CREATE INDEX IX_Diagrams_FolderId ON dbo.Diagrams(FolderId)');
            END;
            IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID('dbo.Diagrams') AND name = 'IX_Diagrams_DeletedAt')
                CREATE INDEX IX_Diagrams_DeletedAt ON dbo.Diagrams(DeletedAt) WHERE DeletedAt IS NOT NULL;
            IF OBJECT_ID('dbo.Collaborators', 'U') IS NULL
            BEGIN
                CREATE TABLE dbo.Collaborators (
                    DiagramId uniqueidentifier NOT NULL REFERENCES dbo.Diagrams(Id) ON DELETE CASCADE,
                    AccountId uniqueidentifier NOT NULL REFERENCES dbo.Accounts(Id),
                    CanEdit bit NOT NULL,
                    PRIMARY KEY (DiagramId, AccountId)
                );
                CREATE INDEX IX_Collaborators_AccountId ON dbo.Collaborators(AccountId);
            END;
            IF OBJECT_ID('dbo.DisabledPermissions', 'U') IS NULL
                CREATE TABLE dbo.DisabledPermissions (
                    Role nvarchar(12) NOT NULL,
                    Permission nvarchar(64) NOT NULL,
                    PRIMARY KEY (Role, Permission)
                );
            IF OBJECT_ID('dbo.EnabledPermissions', 'U') IS NULL
                CREATE TABLE dbo.EnabledPermissions (
                    Role nvarchar(12) NOT NULL,
                    Permission nvarchar(64) NOT NULL,
                    PRIMARY KEY (Role, Permission)
                );
            IF OBJECT_ID('dbo.DiagramFavorites', 'U') IS NULL
                CREATE TABLE dbo.DiagramFavorites (
                    AccountId uniqueidentifier NOT NULL REFERENCES dbo.Accounts(Id) ON DELETE CASCADE,
                    DiagramId uniqueidentifier NOT NULL REFERENCES dbo.Diagrams(Id) ON DELETE CASCADE,
                    PRIMARY KEY (AccountId, DiagramId)
                );
            IF OBJECT_ID('dbo.AuditEntries', 'U') IS NULL
            BEGIN
                CREATE TABLE dbo.AuditEntries (
                    Id bigint NOT NULL IDENTITY PRIMARY KEY,
                    Actor nvarchar(40) NOT NULL,
                    Action nvarchar(150) NOT NULL,
                    Target nvarchar(150) NOT NULL,
                    OccurredAt datetimeoffset NOT NULL,
                    Status int NOT NULL
                );
                CREATE INDEX IX_AuditEntries_OccurredAt ON dbo.AuditEntries(OccurredAt);
                CREATE INDEX IX_AuditEntries_Actor_OccurredAt ON dbo.AuditEntries(Actor, OccurredAt);
                CREATE INDEX IX_AuditEntries_Target_OccurredAt ON dbo.AuditEntries(Target, OccurredAt);
            END;
            """);
        await tx.CommitAsync();
    }
}
