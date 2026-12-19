using CloneProcessOn.Domain;
using CloneProcessOn.Infrastructure;
using Microsoft.EntityFrameworkCore;
using static CloneProcessOn.Web.AccountEndpoints;

namespace CloneProcessOn.Web;

public static class FolderEndpoints
{
    public static void Map(RouteGroupBuilder api)
    {
        var folders = api.MapGroup("/folders").RequireAuthorization("diagram.edit_own");
        folders.MapGet("", async (HttpContext ctx, FlowDb db, CancellationToken ct) =>
            Results.Ok(await db.Folders.Where(f => f.OwnerId == UserId(ctx.User)).OrderBy(f => f.Name)
                .Select(f => new
                {
                    f.Id,
                    f.Name,
                    diagramCount = db.Diagrams.Count(d => d.FolderId == f.Id && d.OwnerId == f.OwnerId && d.DeletedAt == null)
                }).ToListAsync(ct)));
        folders.MapPost("", async (Input input, HttpContext ctx, FlowDb db, CancellationToken ct) =>
        {
            var name = DiagramEndpoints.ValidTitle(input.Name);
            if (name is null) return Error("文件夹名称须为 1 至 100 个可显示字符。");
            var folder = new Folder { Name = name, OwnerId = UserId(ctx.User) };
            db.Folders.Add(folder);
            try { await db.SaveChangesAsync(ct); }
            catch (DbUpdateException error) when (UniqueViolation(error)) { return Error("已存在同名文件夹。", 409); }
            ctx.Items["AuditTarget"] = folder.Id;
            return Results.Ok(new { folder.Id, folder.Name });
        });
        folders.MapPut("/{id:guid}", async (Guid id, Input input, HttpContext ctx, FlowDb db, CancellationToken ct) =>
        {
            var name = DiagramEndpoints.ValidTitle(input.Name);
            if (name is null) return Error("文件夹名称须为 1 至 100 个可显示字符。");
            var folder = await db.Folders.SingleOrDefaultAsync(f => f.Id == id && f.OwnerId == UserId(ctx.User), ct);
            if (folder is null) return Error("找不到这个文件夹。", 404);
            folder.Name = name;
            try { await db.SaveChangesAsync(ct); }
            catch (DbUpdateConcurrencyException) { return Error("找不到这个文件夹。", 404); }
            catch (DbUpdateException error) when (UniqueViolation(error)) { return Error("已存在同名文件夹。", 409); }
            return Results.NoContent();
        });
        folders.MapDelete("/{id:guid}", async (Guid id, HttpContext ctx, FlowDb db, CancellationToken ct) =>
            await db.Folders.Where(f => f.Id == id && f.OwnerId == UserId(ctx.User)).ExecuteDeleteAsync(ct) == 1
                ? Results.NoContent() : Error("找不到这个文件夹。", 404));
    }

    private sealed record Input(string? Name);
}
