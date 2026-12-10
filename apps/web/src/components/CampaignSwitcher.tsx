import type { RecentCampaignSummary } from '@swarm-voice/contracts';
import type { SwarmClient } from '@swarm-voice/sdk';
import { useCallback, useEffect, useRef, useState } from 'react';
import { UI_STRINGS } from '../strings';

export type CampaignListClient = Pick<SwarmClient, 'listSwarms'>;

export interface CampaignSwitcherProps {
  readonly client: CampaignListClient | null;
  readonly selectedCampaignId: string | null;
  readonly onSelect: (campaignId: string) => void;
}

export function CampaignSwitcher({
  client,
  selectedCampaignId,
  onSelect,
}: CampaignSwitcherProps) {
  const [campaigns, setCampaigns] = useState<readonly RecentCampaignSummary[]>(
    [],
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (client === null) {
      setCampaigns([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const response = await client.listSwarms();
      if (mountedRef.current) {
        setCampaigns(response.swarms);
      }
    } catch (err: unknown) {
      if (mountedRef.current) {
        setError(
          err instanceof Error
            ? err.message
            : UI_STRINGS.campaignSwitcherFailedError,
        );
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [client]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <section className="rounded-xl border border-surface-muted bg-surface-panel p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-secondary">
          {UI_STRINGS.campaignSwitcherTitle}
        </h2>
        <button
          type="button"
          disabled={client === null || loading}
          onClick={() => {
            void refresh();
          }}
          className="rounded-lg border border-surface-muted bg-surface-elevated px-2.5 py-1 text-xs font-semibold text-ink-primary hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent-primary"
        >
          {loading
            ? UI_STRINGS.campaignSwitcherRefreshing
            : UI_STRINGS.campaignSwitcherRefresh}
        </button>
      </div>
      {error !== null ? (
        <p role="status" className="mt-2 text-xs text-status-danger">
          {error}
        </p>
      ) : null}
      {campaigns.length === 0 ? (
        <p className="mt-2 text-xs text-ink-muted">
          {UI_STRINGS.noRecentCampaigns}
        </p>
      ) : (
        <ul className="mt-3 flex flex-wrap gap-2">
          {campaigns.map((campaign) => {
            const selected = campaign.campaign_id === selectedCampaignId;
            return (
              <li key={campaign.campaign_id}>
                <button
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onSelect(campaign.campaign_id)}
                  className={`rounded-lg border px-2.5 py-1 text-left text-xs focus:outline-none focus:ring-2 focus:ring-accent-primary ${
                    selected
                      ? 'border-accent-primary bg-accent-soft text-ink-primary'
                      : 'border-surface-muted bg-surface-elevated text-ink-secondary hover:bg-surface-muted'
                  }`}
                >
                  <span className="font-semibold">{campaign.status}</span>{' '}
                  <span className="font-mono">{campaign.campaign_id}</span>
                  <span className="block max-w-[16rem] truncate">
                    {campaign.goal}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
