using CloneProcessOn.Application;
using CloneProcessOn.Infrastructure;
using Microsoft.EntityFrameworkCore;
using static CloneProcessOn.Web.AccountEndpoints;

namespace CloneProcessOn.Web;

public static class DiagramAccessEndpoints
{
    public static void Map(RouteGroupBuilder diagram)
    {
        var collaborators = diagram.MapGroup("/collaborators").RequireAuthorization("diagram.share");
        collaborators.MapGet("", async (Guid id, HttpContext ctx, DiagramService service, FlowDb db, CancellationToken ct) =>
        {
            if (!await service.Active(UserId(ctx.User)).AnyAsync(d => d.Id == id, ct)) return DiagramEndpoints.Missing();
            return Results.Ok(await db.Collaborators.Where(c => c.DiagramId == id)
                .OrderBy(c => c.Account.NormalizedName).Select(c => new { c.Account.Name, c.CanEdit }).ToListAsync(ct));
        });
        collaborators.MapPut("", async (Guid id, CollaboratorInput input, HttpContext ctx, DiagramService service, CancellationToken ct) =>
            await Change(id, input.Name, input.CanEdit, false, ctx, service, ct));
        collaborators.MapDelete("", async (Guid id, string name, HttpContext ctx, DiagramService service, CancellationToken ct) =>
            await Change(id, name, null, false, ctx, service, ct));
        diagram.MapPost("/transfer", async (Guid id, TransferInput input, HttpContext ctx, DiagramService service, CancellationToken ct) =>
            await Change(id, input.Name, null, true, ctx, service, ct)).RequireAuthorization("diagram.transfer");
    }

    private static async Task<IResult> Change(Guid id, string? name, bool? edit, bool transfer,
        HttpContext ctx, DiagramService service, CancellationToken ct)
    {
        if (name?.Trim() is not { Length: > 0 and <= 40 } normalized)
            return Error("请输入正确的用户名。");
        var outcome = await service.ChangeAccess(UserId(ctx.User), id, normalized, edit, transfer, ct);
        return outcome switch
        {
            DiagramService.AccessChange.Success => Results.NoContent(),
            DiagramService.AccessChange.Missing => DiagramEndpoints.Missing(),
            _ => Error("请选择其他可用的注册用户。")
        };
    }

    private sealed record CollaboratorInput(string? Name, bool CanEdit);
    private sealed record TransferInput(string? Name);
}
