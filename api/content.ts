import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import axios from '@/config/axios';
import { ApiEndpoints } from '@/api/endpoints';
import { API_BASE_URL } from '@/config/api-base-url';
import { resolveCachedImage } from '@/lib/offline/imageCache';

export interface ForcingContentRow {
  team_id: number;
  team_name: string;
  specialty_id: number;
  brand_id?: string | null;
  brand_name?: string | null;
  sku_id?: number | null;
  sku_name?: string | null;
  url: string;
  status: string;
  forcing: number | null;
  duration: string | null;
}

export interface ForcingContentResponse {
  success: boolean;
  count: number;
  teamId: number;
  doctorId: string;
  data: ForcingContentRow[];
}

export interface ForcingContentParams {
  teamId?: number;
  doctorId?: string;
  // Institution calls resolve forcing by a chosen specialty instead of a doctor.
  specialtyId?: number;
  /**
   * The calling rep. Only used on the doctor path, to pick WHICH specialty a
   * doctor carrying several resolves to — the same one the Doctor List shows
   * against that doctor for this rep. Without it the server still returns one
   * coherent specialty's deck, just resolved across reps rather than for this
   * one.
   */
  mieId?: string;
}

export interface Specialty {
  specialty_id: number;
  specialty_name: string;
}

export const specialtiesKey = (mieId?: string) =>
  ['specialties', mieId ?? 'all'] as const;

export const getSpecialties = async (mieId?: string): Promise<Specialty[]> => {
  const res = (await axios.get(ApiEndpoints.specialties, {
    params: mieId ? { mieId } : undefined,
  })) as unknown as {
    success: boolean;
    data: Specialty[];
  };
  return res.data ?? [];
};

/**
 * Specialties for the institution-call picker (cached + offline-persisted).
 * Pass the rep's mieId to get only the specialties they hold doctors for —
 * choosing one they carry none of would leave the End-of-call picker empty.
 */
export const useSpecialties = (mieId?: string) => {
  return useQuery({
    queryKey: specialtiesKey(mieId),
    queryFn: () => getSpecialties(mieId),
    staleTime: 30 * 60 * 1000,
  });
};

export interface TeamBrandSku {
  skuId: number | null;
  skuName: string;
  forcing: number | null;
  slideCount: number;
  /** Every image for the SKU, in play order. */
  slideUrls?: string[];
}

export interface TeamBrand {
  brandId: string | null;
  brandName: string;
  forcing: number | null;
  /** Images across the brand, including its SKUs. */
  slideCount: number;
  /** Every image for the brand, in play order. */
  slideUrls?: string[];
  skus: TeamBrandSku[];
}

export const teamBrandsKey = (teamId?: number) =>
  ['team-brands', teamId ?? 'no-team'] as const;

export const getTeamBrands = async (teamId: number): Promise<TeamBrand[]> => {
  const res = (await axios.get(ApiEndpoints.teamBrands, {
    params: { teamId },
  })) as unknown as { success: boolean; data: TeamBrand[] };

  return normalizeTeamBrands(res.data ?? []);
};

/**
 * Points the previews at whatever host this build talks to, the same way slide
 * images are resolved — a stored URL may carry a different origin. Used by the
 * live query and by the daily sync's seed alike, so both file the images under
 * the same address the device cache is keyed on.
 */
export function normalizeTeamBrands(brands: TeamBrand[]): TeamBrand[] {
  return brands.map((brand) => ({
    ...brand,
    slideUrls: (brand.slideUrls ?? []).map(normalizeAssetUrl),
    skus: (brand.skus ?? []).map((sku) => ({
      ...sku,
      slideUrls: (sku.slideUrls ?? []).map(normalizeAssetUrl),
    })),
  }));
}

/** Every image the Content screen can show for these brands. */
export function teamBrandImageUrls(brands: TeamBrand[]): string[] {
  return brands.flatMap((brand) => [
    ...(brand.slideUrls ?? []),
    ...(brand.skus ?? []).flatMap((sku) => sku.slideUrls ?? []),
  ]);
}

/**
 * The brands + SKUs assigned to the rep's team — what they detail on. Cached (and
 * offline-persisted) so the Content Viewing screen works without a network.
 */
export const useTeamBrands = (teamId?: number) => {
  return useQuery({
    queryKey: teamBrandsKey(teamId),
    queryFn: () => getTeamBrands(teamId as number),
    enabled: Boolean(teamId),
    staleTime: 30 * 60 * 1000,
  });
};

/** One SKU in the rep's product book — a name, nothing else. */
export interface MieSku {
  skuId: string | null;
  skuName: string;
}

/** One brand the rep carries, with every SKU under it. */
export interface MieBrand {
  brandId: string | null;
  brandName: string;
  skus: MieSku[];
}

export const mieBrandsKey = (mieId?: string) =>
  ['mie-brands', mieId ?? 'no-mie'] as const;

export const getMieBrands = async (mieId: string): Promise<MieBrand[]> => {
  const res = (await axios.get(ApiEndpoints.mieBrands, {
    params: { mieId },
  })) as unknown as { success: boolean; data: MieBrand[] };

  return res.data ?? [];
};

/**
 * Every brand and SKU mapped to this rep — their whole product book.
 *
 * Sourced from `products`/`brands` (via the rep's team), NOT from the forcing
 * table: forcing only covers what is currently being pushed, which is a subset
 * of what the rep actually carries.
 */
export const useMieBrands = (mieId?: string) => {
  return useQuery<MieBrand[]>({
    queryKey: mieBrandsKey(mieId),
    queryFn: () => getMieBrands(mieId as string),
    enabled: Boolean(mieId),
    staleTime: 30 * 60 * 1000,
  });
};

function parseDurationSeconds(duration: string | null | undefined) {
  const match = String(duration ?? '').match(/(\d+)/);
  const seconds = match ? Number(match[1]) : 10;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 10;
}

export function normalizeAssetUrl(url: string) {
  const rawUrl = String(url ?? '').trim();
  if (!API_BASE_URL || !rawUrl) {
    return rawUrl;
  }

  try {
    const apiOrigin = new URL(API_BASE_URL).origin;
    const sanitizedUrl = rawUrl.replace(/\\/g, '/');
    const assetUrl = new URL(sanitizedUrl, apiOrigin);
    const uploadPathIndex = assetUrl.pathname.toLowerCase().indexOf('/uploads/');

    if (assetUrl.hostname === 'localhost' || assetUrl.hostname === '127.0.0.1') {
      return `${apiOrigin}${encodeURI(assetUrl.pathname)}${assetUrl.search}`;
    }

    if (uploadPathIndex >= 0 && !/^(https?:)?\/\//i.test(sanitizedUrl)) {
      const uploadPath = assetUrl.pathname.slice(uploadPathIndex);
      return `${apiOrigin}${encodeURI(uploadPath)}${assetUrl.search}`;
    }

    return assetUrl.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * A slide's identity for ANALYTICS — the image's path, without the host.
 *
 * The full URL is not stable enough to aggregate on: the same image is served
 * from whatever origin the device happened to be pointed at, so a rep who
 * switched from staging to production would report one slide as two. The path
 * under /uploads is the image, and is the same everywhere it is served from.
 */
export function slideIdentity(url: string) {
  const normalized = normalizeAssetUrl(url);
  if (!normalized) return '';
  try {
    const parsed = new URL(normalized);
    const index = parsed.pathname.toLowerCase().indexOf('/uploads/');
    return index >= 0 ? parsed.pathname.slice(index) : parsed.pathname;
  } catch {
    // A bare path was passed in — already what this returns.
    return normalized;
  }
}

export const forcingContentKey = (
  teamId?: number,
  doctorId?: string,
  specialtyId?: number,
  mieId?: string,
) =>
  [
    'forcing-content',
    teamId ?? 'no-team',
    doctorId ?? 'no-doctor',
    specialtyId ?? 'no-specialty',
    // In the key because it changes the deck: two reps can see the same doctor
    // under different specialties, so a cache shared between them would serve
    // one of them the other's brands.
    mieId ?? 'no-mie',
  ] as const;

/**
 * The offline slide decks from the daily sync: each specialty's deck once, and
 * which deck each doctor plays. A copy per doctor used to be saved instead,
 * and with 1,000 doctors that ran the phone out of memory.
 */
export const offlineDeckKey = (teamId?: number, specialtyId?: string) =>
  ['offline-deck', teamId ?? 'no-team', specialtyId ?? 'no-specialty'] as const;
export const offlineDeckOfKey = (teamId?: number, mieId?: string) =>
  ['offline-deck-of', teamId ?? 'no-team', mieId ?? 'no-mie'] as const;

/** A doctor's deck as the sync left it on the phone, or undefined when it has none. */
function offlineDeck(
  client: QueryClient,
  { teamId, doctorId, specialtyId, mieId }: ForcingContentParams,
): { response: ForcingContentResponse; at: number } | undefined {
  const deckOf = client.getQueryData<Record<string, string>>(offlineDeckOfKey(teamId, mieId));
  const specialty = (doctorId ? deckOf?.[String(doctorId)] : undefined) ?? (specialtyId != null ? String(specialtyId) : undefined);
  if (!specialty) return undefined;
  const key = offlineDeckKey(teamId, specialty);
  const rows = client.getQueryData<ForcingContentRow[]>(key);
  if (!rows) return undefined;
  return {
    response: { success: true, count: rows.length, teamId, doctorId, data: rows } as ForcingContentResponse,
    at: client.getQueryState(key)?.dataUpdatedAt ?? 0,
  };
}

export const getForcingContent = async ({
  teamId,
  doctorId,
  specialtyId,
  mieId,
}: ForcingContentParams): Promise<ForcingContentResponse> => {
  return axios.get(ApiEndpoints.forcingContent, {
    params: {
      teamId,
      doctorId,
      specialtyId,
      mieId,
    },
  }) as unknown as Promise<ForcingContentResponse>;
};

export interface DoctorCallSlide {
  id: string;
  brand: string;
  // Actual brand + SKU names (for call recording); `brand`/`title`/`subtitle`
  // are the display fields.
  brandName?: string;
  skuName?: string;
  title: string;
  subtitle: string;
  bullets: string[];
  durationSeconds: number;
  image?: { uri: string };
  /**
   * The image's address on the server. `image` is the on-device copy when
   * there is one; this is what the slide falls back to if that copy cannot be
   * read, and what it swaps back from once a download lands.
   */
  remoteUri?: string;
  /**
   * What identifies this slide when its time is reported — see `slideIdentity`.
   * NOT `image.uri`, which is the on-device copy and differs per device.
   */
  slideId?: string;
  /** The deck's own play-order value ((priority × 100) + sequence). */
  forcing?: number | null;
}

function numericPriority(value: number | null | undefined) {
  return Number.isFinite(Number(value)) ? Number(value) : Number.MAX_SAFE_INTEGER;
}

// Group key = SKU (sku-wise forcing) or brand (brand-wise forcing, no SKU).
function forcingGroupKey(row: ForcingContentRow) {
  return row.sku_name || row.brand_name || '';
}

function sortForcingRows(rows: ForcingContentRow[]) {
  const groupPriorityBySku = new Map<string, number>();

  rows.forEach((row) => {
    const key = forcingGroupKey(row);
    const priority = numericPriority(row.forcing);
    const current = groupPriorityBySku.get(key);
    if (current == null || priority < current) {
      groupPriorityBySku.set(key, priority);
    }
  });

  return [...rows].sort((left, right) => {
    const leftGroup = groupPriorityBySku.get(forcingGroupKey(left)) ?? Number.MAX_SAFE_INTEGER;
    const rightGroup = groupPriorityBySku.get(forcingGroupKey(right)) ?? Number.MAX_SAFE_INTEGER;
    if (leftGroup !== rightGroup) {
      return leftGroup - rightGroup;
    }

    const leftPriority = numericPriority(left.forcing);
    const rightPriority = numericPriority(right.forcing);
    if (leftPriority !== rightPriority) {
      return leftPriority - rightPriority;
    }

    const leftUrl = left.url ?? '';
    const rightUrl = right.url ?? '';
    return leftUrl.localeCompare(rightUrl);
  });
}

export const useForcingSlides = ({
  teamId,
  doctorId,
  specialtyId,
  mieId,
}: ForcingContentParams) => {
  const client = useQueryClient();
  const params = { teamId, doctorId, specialtyId, mieId };
  return useQuery({
    queryKey: forcingContentKey(teamId, doctorId, specialtyId, mieId),
    queryFn: () => getForcingContent(params),
    // Offline (or until the live deck arrives): the deck the daily sync saved,
    // dated when it was synced so it is refreshed online like any cached deck.
    initialData: () => offlineDeck(client, params)?.response,
    initialDataUpdatedAt: () => offlineDeck(client, params)?.at,
    enabled: Boolean(teamId && (doctorId || specialtyId)),
    staleTime: 5 * 60 * 1000,
    select: (response): DoctorCallSlide[] =>
      sortForcingRows(response.data)
        .map((row, index) => ({
        id: `${row.sku_name || row.brand_name}-${row.forcing ?? index}-${index}`,
        brand: row.team_name || 'Searle Pharmaceuticals',
        brandName: row.brand_name || undefined,
        skuName: row.sku_name || undefined,
        title: row.brand_name || row.sku_name || 'Forcing Content',
        subtitle: row.sku_name || row.brand_name || 'Doctor Call',
        bullets: [],
        durationSeconds: parseDurationSeconds(row.duration),
        // Use the on-device copy when available so slides play offline.
        image: { uri: resolveCachedImage(normalizeAssetUrl(row.url)) ?? '' },
        remoteUri: normalizeAssetUrl(row.url) || undefined,
        slideId: slideIdentity(row.url),
        forcing: row.forcing ?? null,
      })),
  });
};

/** Image URLs (as the slides will request them) for a forcing response. */
export function forcingImageUrls(response: ForcingContentResponse): string[] {
  return response.data
    .map((row) => normalizeAssetUrl(row.url))
    .filter(Boolean);
}

