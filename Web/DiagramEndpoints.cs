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
        owned.MapGet("", async (string? q, bool? trash, int? page, string? sort, HttpContext ctx,
            DiagramService diagrams, CancellationToken ct) =>
        {
            var user = UserId(ctx.User);
            var withinRetention = DateTimeOffset.UtcNow.AddDays(-30);
            var query = trash == true
                ? diagrams.Owned(user).Where(d => d.DeletedAt >= withinRetention)
                : diagrams.Active(user);
            if (!string.IsNullOrWhiteSpace(q)) query = query.Where(d => d.Title.Contains(q.Trim()));
            var total = await query.CountAsync(ct);
            var current = Math.Clamp(page ?? 1, 1, Math.Max(1, (total + 19) / 20));
            var ordered = sort == "title" ? query.OrderBy(d => d.Title) : query.OrderByDescending(d => d.UpdatedAt);
            var items = await ordered.ThenBy(d => d.Id).Skip((current - 1) * 20).Take(20)
                .Select(d => new { d.Id, d.Title, d.UpdatedAt, d.DeletedAt, d.Version }).ToListAsync(ct);
            return Results.Ok(new { items, total, page = current });
        });

        owned.MapPost("", async (TitleInput input, HttpContext ctx, DiagramService service, CancellationToken ct) =>
        {
            var title = ValidTitle(input.Title);
            if (title is null) return InvalidTitle();
            var d = await service.Create(UserId(ctx.User), title, null, ct);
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
            return Results.Ok(new { d.Id, d.Title, d.Version });
        }).RequireAuthorization(p => p.RequireRole(Roles.User));

        var diagram = owned.MapGroup("/{id:guid}");
        diagram.MapGet("", async (Guid id, HttpContext ctx, DiagramService service, CancellationToken ct) =>
        {
            var item = await service.Active(UserId(ctx.User)).Where(d => d.Id == id)
                .Select(d => new { d.Id, d.Title, d.Version }).SingleOrDefaultAsync(ct);
            return item is null ? Missing() : Results.Ok(item);
        }).RequireAuthorization("diagram.edit_own");

        diagram.MapGet("/content", async (Guid id, long? number, bool? download, HttpContext ctx,
            DiagramService service, CancellationToken ct) =>
        {
            if ((download == true || number.HasValue) && !ctx.User.IsInRole(Roles.User)) return Results.Forbid();
            var user = UserId(ctx.User);
            var title = await service.Active(user).Where(d => d.Id == id).Select(d => d.Title).SingleOrDefaultAsync(ct);
            if (title is null) return Missing();
            var bytes = await service.Read(user, id, number, ct);
            return bytes is null ? Missing() : Results.File(bytes, "application/octet-stream",
                download == true ? FileName(title) + ".drawio" : null);
        }).RequireAuthorization("diagram.edit_own");

        diagram.MapPut("/content", async (Guid id, long version, HttpContext ctx, DiagramService service, CancellationToken ct) =>
        {
            if (ctx.Request.ContentLength > DiagramService.Limit) return Error("图文件不得超过 5 MB。", 413);
            var bytes = await ReadBytes(ctx.Request.Body, ct);
            if (bytes is null) return Error("图文件不得超过 5 MB。", 413);
            if (bytes.Length == 0) return Error("图文件不能为空。");
            return await Save(service, UserId(ctx.User), id, version, bytes, ct);
        }).RequireAuthorization("diagram.edit_own");

        diagram.MapPut("/title", async (Guid id, TitleInput input, HttpContext ctx, DiagramService service, CancellationToken ct) =>
        {
            var title = ValidTitle(input.Title);
            if (title is null) return InvalidTitle();
            var now = DateTimeOffset.UtcNow;
            var changed = await service.Active(UserId(ctx.User)).Where(d => d.Id == id)
                .ExecuteUpdateAsync(set => set.SetProperty(d => d.Title, title).SetProperty(d => d.UpdatedAt, now), ct);
            return changed == 0 ? Missing() : Results.NoContent();
        }).RequireAuthorization(p => p.RequireRole(Roles.User));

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

        diagram.MapGet("/versions", async (Guid id, HttpContext ctx, DiagramService service, FlowDb db, CancellationToken ct) =>
        {
            if (!await service.Active(UserId(ctx.User)).AnyAsync(d => d.Id == id, ct)) return Missing();
            var history = await db.Versions.Where(v => v.DiagramId == id).OrderByDescending(v => v.Number)
                .Select(v => new { v.Number, v.CreatedAt }).ToListAsync(ct);
            return Results.Ok(history);
        }).RequireAuthorization(p => p.RequireRole(Roles.User));

        diagram.MapPost("/versions/{number:long}/rollback", async (Guid id, long number, VersionInput input, HttpContext ctx,
            DiagramService service, CancellationToken ct) =>
        {
            var user = UserId(ctx.User);
            var bytes = await service.Read(user, id, number, ct);
            return bytes is null ? Missing() : await Save(service, user, id, input.Version, bytes, ct);
        }).RequireAuthorization(p => p.RequireRole(Roles.User));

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
            if (input.Hours is not (null or 1 or 24 or 168)) return Error("请选择列表中的有效期。");
            DateTimeOffset? expires = input.Hours is int hours ? DateTimeOffset.UtcNow.AddHours(hours) : null;
            var token = await service.Share(UserId(ctx.User), id, expires, ct);
            return token is null ? Missing() : Results.Ok(new { path = "/s/" + token, expiresAt = expires });
        });
        shares.MapDelete("", async (Guid id, HttpContext ctx, DiagramService service, CancellationToken ct) =>
            await service.Revoke(UserId(ctx.User), id, ct) ? Results.NoContent() : Missing());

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

        app.MapGet("/s/{token}", async (string token, HttpContext ctx, DiagramService service, CancellationToken ct) =>
        {
            var status = ctx.User.Identity?.IsAuthenticated == true ? 403 : 404;
            if (status != 403 && DiagramService.TokenShape(token) &&
                await service.ValidShare(token, DateTimeOffset.UtcNow).AnyAsync(ct)) status = 200;
            var html = await File.ReadAllTextAsync(Path.Combine(app.Environment.WebRootPath, "share-shell.html"), ct);
            return Results.Content(html, "text/html; charset=utf-8", statusCode: status);
        }).AllowAnonymous();

        api.MapGet("/public/{token}", async (string token, HttpContext ctx, DiagramService service, CancellationToken ct) =>
        {
            if (ctx.User.Identity?.IsAuthenticated == true) return Error("请在未登录的浏览器窗口中查看分享。", 403);
            if (!DiagramService.TokenShape(token)) return InvalidShare();
            var data = await service.OpenShare(token, ct);
            return data is null ? InvalidShare() : Results.Ok(data);
        }).AllowAnonymous();
    }

    private static async Task<IResult> Save(DiagramService service, Guid user, Guid id, long expected, byte[] bytes, CancellationToken ct)
    {
        var saved = await service.Save(user, id, expected, bytes, ct);
        if (saved.HasValue) return Results.Ok(new { version = saved.Value });
        var current = await service.Active(user).Where(d => d.Id == id).Select(d => (long?)d.Version).SingleOrDefaultAsync(ct);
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

    private static string? ValidTitle(string? title) => title?.Trim() is { Length: > 0 and <= 100 } value &&
        !value.Any(char.IsControl) ? value : null;
    private static string FileName(string title) => string.Concat(title.Select(c => "<>:\"/\\|?*".Contains(c) ? '_' : c)).TrimEnd('.');
    private static IResult InvalidTitle() => Error("标题须为 1 至 100 个可显示字符。");
    private static IResult Missing() => Error("找不到这张流程图。", 404);
    private static IResult InvalidShare() => Error("此分享链接无效或已失效。", 404);
    private sealed record TitleInput(string? Title);
    private sealed record ShareInput(int? Hours);
    private sealed record VersionInput(long Version);
}
