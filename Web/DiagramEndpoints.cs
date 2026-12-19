using System.Security.Claims;
using CloneProcessOn.Application;
using CloneProcessOn.Domain;
using CloneProcessOn.Infrastructure;
using Microsoft.EntityFrameworkCore;
using static CloneProcessOn.Web.AccountEndpoints;

namespace CloneProcessOn.Web;

public static class DiagramEndpoints
{
    public static void Map(WebApplication app, RouteGroupBuilder api)
    {
        var owned = api.MapGroup("/diagrams").RequireAuthorization();
        owned.MapGet("", async (string? q, bool? trash, int? page, string? sort, string? scope, Guid? folder,
            bool? root, DateTimeOffset? from, DateTimeOffset? to, HttpContext ctx, FlowDb db,
            DiagramService diagrams, Permissions permissions, CancellationToken ct) =>
        {
            var user = UserId(ctx.User);
            var shared = scope == "shared";
            var global = scope == "all";
            var favorites = scope == "favorites";
            var grants = await Grants(ctx, permissions, ct);
            if (shared && !grants.Contains("diagram.edit_shared")) return Results.Forbid();
            if (from > to) return Error("创建时间的起点须早于终点。");
            var withinRetention = DateTimeOffset.UtcNow.AddDays(-30);
            var query = trash == true
                ? diagrams.Owned(user).Where(d => d.DeletedAt >= withinRetention)
                : favorites
                    ? diagrams.Accessible(user, grants.Contains("diagram.edit_own"), grants.Contains("diagram.edit_shared"), false).Where(d => db.DiagramFavorites.Any(f => f.AccountId == user && f.DiagramId == d.Id))
                    : shared || global ? diagrams.Accessible(user, global, grants.Contains("diagram.edit_shared"), false) : diagrams.Active(user);
            if (scope == "own" && trash != true)
            {
                if (folder.HasValue) query = query.Where(d => d.OwnerId == user && d.FolderId == folder);
                else if (root != false) query = query.Where(d => d.OwnerId == user && d.FolderId == null);
            }
            if (!string.IsNullOrWhiteSpace(q)) query = query.Where(d => d.Title.Contains(q.Trim()));
            if (scope != "own" && !shared && folder.HasValue) query = query.Where(d => d.OwnerId == user && d.FolderId == folder);
            else if (scope != "own" && !shared && root == true) query = query.Where(d => d.OwnerId == user && d.FolderId == null);
            if (from.HasValue) query = query.Where(d => d.CreatedAt >= from);
            if (to.HasValue) query = query.Where(d => d.CreatedAt < to);
            var total = await query.CountAsync(ct);
            var current = Page(page, total);
            var ordered = sort == "title" ? query.OrderBy(d => d.Title) : query.OrderByDescending(d => d.UpdatedAt);
            var mayEditOwn = grants.Contains("diagram.edit_own");
            var mayEditShared = grants.Contains("diagram.edit_shared");
            var items = await ordered.ThenBy(d => d.Id).Skip((current - 1) * 20).Take(20)
                .Select(d => new { d.Id, d.Title, d.UpdatedAt, d.DeletedAt, d.Version,
                    owner = d.OwnerId == user, folderId = d.OwnerId == user ? d.FolderId : null,
                    folderName = d.OwnerId == user && d.Folder != null ? d.Folder.Name : null,
                    ownerName = db.Accounts.Where(a => a.Id == d.OwnerId).Select(a => a.Name).FirstOrDefault(),
                    isFavorite = db.DiagramFavorites.Any(f => f.AccountId == user && f.DiagramId == d.Id),
                    canEdit = d.OwnerId == user ? mayEditOwn : mayEditShared && d.Collaborators.Any(c => c.AccountId == user && c.CanEdit) })
                .ToListAsync(ct);
            return Results.Ok(new { items, total, page = current });
        });

        api.MapDelete("/trash", async (bool? confirmed, HttpContext ctx, FlowDb db, CancellationToken ct) =>
        {
            if (confirmed != true) return Error("请再次确认清空回收站。", 400);
            var user = UserId(ctx.User);
            var deleted = await db.Diagrams.Where(d => d.OwnerId == user && d.DeletedAt != null)
                .ExecuteDeleteAsync(ct);
            ctx.Items["AuditTarget"] = $"{deleted} diagrams";
            return Results.Ok(new { deleted });
        }).RequireAuthorization("diagram.delete_own");

        owned.MapPost("/bulk-trash", async (BulkIds input, HttpContext ctx, DiagramService service, CancellationToken ct) =>
        {
            var ids = input.Ids?.Distinct().ToArray();
            if (ids is null || ids.Length is < 1 or > 100) return Error("请选择 1 至 100 个流程图。");
            var moved = await service.TrashMany(UserId(ctx.User), ids, ct);
            ctx.Items["AuditTarget"] = $"{moved} diagrams";
            return Results.Ok(new { moved });
        }).RequireAuthorization("diagram.delete_own");

        owned.MapPut("/{id:guid}/favorite", async (Guid id, HttpContext ctx, DiagramService service,
            Permissions permissions, FlowDb db, CancellationToken ct) =>
        {
            var user = UserId(ctx.User);
            var grants = await Grants(ctx, permissions, ct);
            var access = await service.Accessible(user, grants.Contains("diagram.edit_own"),
                grants.Contains("diagram.edit_shared"), false)
                .AnyAsync(d => d.Id == id, ct);
            if (!access) return Missing();
            await using var tx = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable, ct);
            if (!await db.DiagramFavorites.AnyAsync(f => f.AccountId == user && f.DiagramId == id, ct))
            {
                db.DiagramFavorites.Add(new DiagramFavorite { AccountId = user, DiagramId = id });
                await db.SaveChangesAsync(ct);
            }
            await tx.CommitAsync(ct);
            return Results.NoContent();
        }).RequireAuthorization("diagram.open");

        owned.MapDelete("/{id:guid}/favorite", async (Guid id, HttpContext ctx, FlowDb db, CancellationToken ct) =>
        {
            await db.DiagramFavorites.Where(f => f.AccountId == UserId(ctx.User) && f.DiagramId == id)
                .ExecuteDeleteAsync(ct);
            return Results.NoContent();
        }).RequireAuthorization("diagram.open");

        owned.MapPost("", async (TitleInput input, HttpContext ctx, DiagramService service, CancellationToken ct) =>
        {
            var title = ValidTitle(input.Title);
            if (title is null) return InvalidTitle();
            var d = await service.Create(UserId(ctx.User), title, null, ct, input.FolderId);
            if (d is null) return MissingFolder();
            ctx.Items["AuditTarget"] = d.Id;
            return Results.Ok(new { d.Id, d.Title, d.Version });
        }).RequireAuthorization("diagram.create");

        owned.MapPost("/import", async (HttpContext ctx, DiagramService service, CancellationToken ct) =>
        {
            if (!ctx.Request.HasFormContentType) return Error("请选择 .drawio 文件。");
            var form = await ctx.Request.ReadFormAsync(ct);
            var file = form.Files.GetFile("file");
            if (file is null || !file.FileName.EndsWith(".drawio", StringComparison.OrdinalIgnoreCase))
                return Error("请选择 .drawio 文件。");
            if (file.Length is < 1 or > DiagramService.Limit) return Error("文件大小须在 1 字节至 5 MB 之间。", 413);
            var title = ValidTitle(Path.GetFileNameWithoutExtension(file.FileName));
            if (title is null) return InvalidTitle();
            using var buffer = new MemoryStream((int)file.Length);
            await file.CopyToAsync(buffer, ct);
            var d = await service.Create(UserId(ctx.User), title, buffer.ToArray(), ct);
            ctx.Items["AuditTarget"] = d!.Id;
            return Results.Ok(new { d!.Id, d.Title, d.Version });
        }).RequireAuthorization("diagram.create");

        var diagram = owned.MapGroup("/{id:guid}");
        diagram.MapGet("", async (Guid id, HttpContext ctx, DiagramService service, Permissions permissions, CancellationToken ct) =>
        {
            var access = await Access(ctx, service, permissions, ct);
            var user = UserId(ctx.User);
            var item = await access.Readable.Where(d => d.Id == id)
                .Select(d => new { d.Id, d.Title, d.Version, owner = d.OwnerId == user,
                    canEdit = access.Editable.Any(e => e.Id == d.Id) }).SingleOrDefaultAsync(ct);
            return item is null ? Missing() : Results.Ok(item);
        }).RequireAuthorization("diagram.open");

        diagram.MapGet("/content", async (Guid id, long? number, bool? download, HttpContext ctx,
            DiagramService service, Permissions permissions, CancellationToken ct) =>
        {
            var access = await Access(ctx, service, permissions, ct);
            var allowed = download == true || number.HasValue ? access.Editable : access.Readable;
            var snapshot = await service.ReadSnapshot(allowed, id, number, ct);
            if (snapshot is null) return Missing();
            ctx.Response.Headers["X-Diagram-Version"] = snapshot.Number.ToString(System.Globalization.CultureInfo.InvariantCulture);
            return Results.File(snapshot.Xml, "application/octet-stream",
                download == true ? FileName(snapshot.Title) + ".drawio" : null);
        }).RequireAuthorization("diagram.open");

        diagram.MapPut("/content", async (Guid id, long version, HttpContext ctx, DiagramService service,
            Permissions permissions, CancellationToken ct) =>
        {
            if (ctx.Request.ContentLength > DiagramService.Limit) return Error("图文件不得超过 5 MB。", 413);
            var bytes = await ReadBytes(ctx.Request.Body, ct);
            if (bytes is null) return Error("图文件不得超过 5 MB。", 413);
            if (bytes.Length == 0) return Error("图文件不能为空。");
            var access = await Access(ctx, service, permissions, ct);
            return await Save(service, access.Editable, id, version, bytes, ct);
        }).RequireAuthorization("diagram.write");

        // 权限点在处理器前由授权中间件拦截；通过后再以 Active(UserId) 校验目标图归属。
        diagram.MapPut("/title", async (Guid id, TitleInput input, HttpContext ctx, DiagramService service, CancellationToken ct) =>
        {
            var title = ValidTitle(input.Title);
            if (title is null) return InvalidTitle();
            var now = DateTimeOffset.UtcNow;
            var changed = await service.Active(UserId(ctx.User)).Where(d => d.Id == id)
                .ExecuteUpdateAsync(set => set.SetProperty(d => d.Title, title).SetProperty(d => d.UpdatedAt, now), ct);
            return changed == 0 ? Missing() : Results.NoContent();
        }).RequireAuthorization("diagram.edit_own");

        diagram.MapPut("/folder", async (Guid id, FolderInput input, HttpContext ctx, DiagramService service, CancellationToken ct) =>
            await service.Move(UserId(ctx.User), id, input.FolderId, ct) ? Results.NoContent() : Error("流程图不存在，或目标文件夹不属于当前账号。", 404))
            .RequireAuthorization("diagram.edit_own");

        diagram.MapPost("/copy", async (Guid id, TitleInput input, HttpContext ctx, DiagramService service,
            Permissions permissions, CancellationToken ct) =>
        {
            var title = ValidTitle(input.Title);
            if (title is null) return InvalidTitle();
            var access = await Access(ctx, service, permissions, ct);
            var bytes = await service.Read(access.Editable, id, null, ct);
            if (bytes is null) return Missing();
            var d = await service.Create(UserId(ctx.User), title, bytes, ct, input.FolderId);
            return d is null ? MissingFolder() : Results.Ok(new { d.Id, d.Title, d.Version });
        }).RequireAuthorization("diagram.create", "diagram.write");

        diagram.MapDelete("", async (Guid id, HttpContext ctx, DiagramService service, CancellationToken ct) =>
            await service.Trash(UserId(ctx.User), id, ct) ? Results.NoContent() : Missing())
            .RequireAuthorization("diagram.delete_own");

        diagram.MapPost("/restore", async (Guid id, HttpContext ctx, DiagramService service, CancellationToken ct) =>
        {
            var now = DateTimeOffset.UtcNow;
            var cutoff = now.AddDays(-30);
            var changed = await service.Owned(UserId(ctx.User)).Where(d => d.Id == id && d.DeletedAt >= cutoff)
                .ExecuteUpdateAsync(set => set.SetProperty(d => d.DeletedAt, (DateTimeOffset?)null)
                    .SetProperty(d => d.UpdatedAt, now), ct);
            return changed == 0 ? Missing() : Results.NoContent();
        }).RequireAuthorization("diagram.restore");

        diagram.MapDelete("/permanent", async (Guid id, bool confirmed, HttpContext ctx, DiagramService service, CancellationToken ct) =>
        {
            if (!confirmed) return Error("请先确认彻底删除。");
            var cutoff = DateTimeOffset.UtcNow.AddDays(-30);
            var deleted = await service.Owned(UserId(ctx.User)).Where(d => d.Id == id && d.DeletedAt >= cutoff)
                .ExecuteDeleteAsync(ct);
            return deleted == 1 ? Results.NoContent() : Missing();
        }).RequireAuthorization("diagram.delete_own");

        diagram.MapGet("/versions", async (Guid id, HttpContext ctx, DiagramService service, FlowDb db,
            Permissions permissions, CancellationToken ct) =>
        {
            var access = await Access(ctx, service, permissions, ct);
            var history = await db.Versions.Where(v => v.DiagramId == id && access.Editable.Any(d => d.Id == v.DiagramId))
                .OrderByDescending(v => v.Number)
                .Select(v => new { v.Number, v.CreatedAt }).ToListAsync(ct);
            return history.Count == 0 ? Missing() : Results.Ok(history);
        }).RequireAuthorization("diagram.write");

        diagram.MapPost("/versions/{number:long}/rollback", async (Guid id, long number, VersionInput input, HttpContext ctx,
            DiagramService service, Permissions permissions, CancellationToken ct) =>
        {
            var access = await Access(ctx, service, permissions, ct);
            var bytes = await service.Read(access.Editable, id, number, ct);
            return bytes is null ? Missing() : await Save(service, access.Editable, id, input.Version, bytes, ct);
        }).RequireAuthorization("diagram.write");

        var shares = diagram.MapGroup("/share").RequireAuthorization("diagram.share");
        shares.MapGet("", async (Guid id, HttpContext ctx, DiagramService service, CancellationToken ct) =>
        {
            var d = await service.Active(UserId(ctx.User)).Where(d => d.Id == id)
                .Include(d => d.Share).SingleOrDefaultAsync(ct);
            if (d is null) return Missing();
            var s = d.Share;
            var status = s is null ? "none" : s.RevokedAt.HasValue ? "revoked" :
                s.ExpiresAt <= DateTimeOffset.UtcNow ? "expired" : "active";
            return Results.Ok(new { status, s?.ExpiresAt, s?.Visits });
        });
        shares.MapPost("", async (Guid id, ShareInput input, HttpContext ctx, DiagramService service, CancellationToken ct) =>
        {
            var now = DateTimeOffset.UtcNow;
            if (input.Hours is not (null or 1 or 24 or 168) || (input.Hours.HasValue && input.ExpiresAt.HasValue))
                return Error("请选择一种有效期。");
            if (input.ExpiresAt <= now) return Error("到期时间须晚于当前时间。");
            DateTimeOffset? expires = input.Hours is int hours ? now.AddHours(hours) : input.ExpiresAt?.ToUniversalTime();
            var token = await service.Share(UserId(ctx.User), id, expires, ct);
            return token is null ? Missing() : Results.Ok(new { path = "/s/" + token, expiresAt = expires });
        });
        shares.MapDelete("", async (Guid id, HttpContext ctx, DiagramService service, CancellationToken ct) =>
            await service.Revoke(UserId(ctx.User), id, ct) ? Results.NoContent() : Missing());
        DiagramAccessEndpoints.Map(diagram);

        api.MapGet("/admin/metadata", async (string? q, int? page, FlowDb db, CancellationToken ct) =>
        {
            var query = db.Diagrams.AsNoTracking();
            if (!string.IsNullOrWhiteSpace(q)) query = query.Where(d => d.Title.Contains(q.Trim()));
            var total = await query.CountAsync(ct);
            var current = Math.Clamp(page ?? 1, 1, Math.Max(1, (total + 19) / 20));
            var items = await query.OrderByDescending(d => d.UpdatedAt).ThenBy(d => d.Id).Skip((current - 1) * 20).Take(20)
                .Select(d => new { d.Title, creator = d.Creator.Name, d.Size, d.CreatedAt, d.UpdatedAt }).ToListAsync(ct);
            return Results.Ok(new { items, total, page = current });
        }).RequireAuthorization("admin.metadata_view");

        app.MapGet("/s/{token}", async (string token, HttpContext ctx, DiagramService service, Permissions permissions, CancellationToken ct) =>
        {
            var status = ctx.User.Identity?.IsAuthenticated == true ? 403 : 404;
            if (status != 403 && DiagramService.TokenShape(token) && await GuestAllowed(permissions, ct) &&
                await service.ValidShare(token, DateTimeOffset.UtcNow).AnyAsync(ct)) status = 200;
            var html = await File.ReadAllTextAsync(Path.Combine(app.Environment.WebRootPath, "share-shell.html"), ct);
            return Results.Content(html, "text/html; charset=utf-8", statusCode: status);
        }).AllowAnonymous();

        api.MapGet("/public/{token}", async (string token, HttpContext ctx, DiagramService service, Permissions permissions, CancellationToken ct) =>
        {
            if (ctx.User.Identity?.IsAuthenticated == true) return Error("请在未登录的浏览器窗口中查看分享。", 403);
            if (!DiagramService.TokenShape(token) || !await GuestAllowed(permissions, ct)) return InvalidShare();
            var data = await service.OpenShare(token, ct);
            return data is null ? InvalidShare() : Results.Ok(data);
        }).AllowAnonymous();

        app.MapMethods("/api/public/{token}", ["HEAD"], async (string token, HttpContext ctx, DiagramService service,
            Permissions permissions, CancellationToken ct) =>
        {
            if (ctx.User.Identity?.IsAuthenticated == true) return Results.StatusCode(403);
            return DiagramService.TokenShape(token) && await GuestAllowed(permissions, ct) &&
                await service.ValidShare(token, DateTimeOffset.UtcNow).AnyAsync(ct)
                ? Results.NoContent() : Results.NotFound();
        }).AllowAnonymous();
    }

    private static async Task<IResult> Save(DiagramService service, IQueryable<Diagram> editable, Guid id,
        long expected, byte[] bytes, CancellationToken ct)
    {
        var saved = await service.Save(editable, id, expected, bytes, ct);
        if (saved.HasValue) return Results.Ok(new { version = saved.Value });
        var current = await editable.Where(d => d.Id == id).Select(d => (long?)d.Version).SingleOrDefaultAsync(ct);
        return current is null ? Missing() : Results.Json(new { version = current, message = "这张图已有更新。" }, statusCode: 409);
    }

    private static async Task<byte[]?> ReadBytes(Stream source, CancellationToken ct)
    {
        using var buffer = new MemoryStream();
        var block = new byte[65536];
        int read;
        while ((read = await source.ReadAsync(block, ct)) > 0)
        {
            if (buffer.Length + read > DiagramService.Limit) return null;
            buffer.Write(block, 0, read);
        }
        return buffer.ToArray();
    }

    internal static string? ValidTitle(string? title) => title?.Trim() is { Length: > 0 and <= 100 } value &&
        !value.Any(char.IsControl) ? value : null;
    private static string FileName(string title) => string.Concat(title.Select(c => "<>:\"/\\|?*".Contains(c) ? '_' : c)).TrimEnd('.');
    private static IResult InvalidTitle() => Error("标题须为 1 至 100 个可显示字符。");
    internal static IResult Missing() => Error("找不到这张流程图。", 404);
    private static IResult MissingFolder() => Error("找不到这个文件夹。", 404);
    private static IResult InvalidShare() => Error("此分享链接无效或已失效。", 404);
    private static Task<HashSet<string>> Grants(HttpContext ctx, Permissions permissions, CancellationToken ct) =>
        permissions.For(ctx.User.FindFirstValue(ClaimTypes.Role), ct);
    private static async Task<bool> GuestAllowed(Permissions permissions, CancellationToken ct) =>
        (await permissions.For(Roles.Guest, ct)).Contains("diagram.view_shared");
    private static async Task<(IQueryable<Diagram> Readable, IQueryable<Diagram> Editable)> Access(
        HttpContext ctx, DiagramService service, Permissions permissions, CancellationToken ct)
    {
        // 组合当前角色权限、用户 ID 和协作者记录，产生只包含当前请求可读/可编辑资源的查询。
        var grants = await Grants(ctx, permissions, ct);
        var user = UserId(ctx.User);
        var own = grants.Contains("diagram.edit_own");
        var shared = grants.Contains("diagram.edit_shared");
        return (service.Accessible(user, own, shared, false),
            service.Accessible(user, own, shared && grants.Contains("diagram.edit_shared"), true));
    }

    private sealed record TitleInput(string? Title, Guid? FolderId);
    private sealed record BulkIds(Guid[]? Ids);
    private sealed record FolderInput(Guid? FolderId);
    private sealed record ShareInput(int? Hours, DateTimeOffset? ExpiresAt);
    private sealed record VersionInput(long Version);
}
