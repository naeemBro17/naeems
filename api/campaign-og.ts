// Vercel serverless function — Batch 78 (campaign link previews).
//
// Same idea as product-og.ts: vercel.json sends ONLY link-preview robots'
// requests for /campaign/:slug here (a `has` user-agent condition). Real
// visitors get the normal app. Asks the database for the campaign
// (campaign_link_preview(): only a switched-on campaign, live or still to
// come) and shows its name and "Up to X% off". Over, unknown, or the
// Batch 78 SQL not run yet: the shop's own preview.

import { SITE_URL, campaignPreview, isCampaignSlug, renderPreviewHtml, shopPreview } from './_og.js';

interface MinimalRequest {
  query: Record<string, string | string[] | undefined>;
}

interface MinimalResponse {
  setHeader(name: string, value: string): void;
  status(code: number): MinimalResponse;
  send(body: string): void;
}

interface CampaignRow {
  name: string;
  style: string;
  status: string;
  max_off: number | string | null;
}

export default async function handler(req: MinimalRequest, res: MinimalResponse): Promise<void> {
  const slugParam = req.query.slug;
  const slug = Array.isArray(slugParam) ? slugParam[0] : slugParam;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  // Short: the sale's start and end change what the preview should say.
  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=600');

  const url = slug ? `${SITE_URL}/campaign/${slug}` : `${SITE_URL}/`;
  const fallback = () => {
    res.status(200).send(renderPreviewHtml(shopPreview(url)));
  };

  const supabaseUrl = process.env.VITE_SUPABASE_URL;
  const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY;
  if (!slug || !isCampaignSlug(slug) || !supabaseUrl || !supabaseAnonKey) {
    fallback();
    return;
  }

  try {
    const apiRes = await fetch(`${supabaseUrl}/rest/v1/rpc/campaign_link_preview`, {
      method: 'POST',
      headers: {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${supabaseAnonKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ p_slug: slug }),
    });
    if (!apiRes.ok) {
      fallback();
      return;
    }
    const row = (await apiRes.json()) as CampaignRow | null;
    if (!row || typeof row.name !== 'string' || row.status === 'ended') {
      fallback();
      return;
    }
    res.status(200).send(renderPreviewHtml(campaignPreview(row.name, Number(row.max_off ?? 0) || 0, String(row.style), url)));
  } catch {
    fallback();
  }
}
