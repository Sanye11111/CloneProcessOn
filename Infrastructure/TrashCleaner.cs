using Microsoft.EntityFrameworkCore;

namespace CloneProcessOn.Infrastructure;

public sealed class TrashCleaner(IServiceScopeFactory scopes, ILogger<TrashCleaner> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromHours(1));
        do
        {
            try
            {
                using var scope = scopes.CreateScope();
                var db = scope.ServiceProvider.GetRequiredService<FlowDb>();
                var cutoff = DateTimeOffset.UtcNow.AddDays(-30);
                await db.Diagrams.Where(d => d.DeletedAt < cutoff).ExecuteDeleteAsync(stoppingToken);
            }
            catch (Exception error) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogError(error, "Unable to purge expired diagrams.");
            }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }
}
