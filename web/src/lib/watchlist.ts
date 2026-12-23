export const WATCHLIST_CATEGORIES = [
  'Suspect',
  'Wanted',
  'Person of Interest',
  'Missing',
  'Witness',
  'Victim',
] as const;

export type WatchlistCategory = (typeof WATCHLIST_CATEGORIES)[number];

export interface WatchlistPerson {
  id: string;
  full_name: string;
  alias: string | null;
  category: string;
  id_number: string | null;
  phone: string | null;
  address: string | null;
  notes: string | null;
  photo_storage_path: string;
  photo_mime_type: string;
  added_by: string | null;
  created_at: string;
  photoUrl?: string;
}

export interface WatchlistCandidate {
  id: string;
  full_name: string;
  alias: string | null;
  category: string;
  id_number: string | null;
  phone: string | null;
  address: string | null;
  notes: string | null;
  photoMimeType: string;
  photoBase64: string;
}

export interface WatchlistMatch {
  personId: string;
  fullName: string;
  alias: string | null;
  category: string;
  idNumber: string | null;
  phone: string | null;
  address: string | null;
  notes: string | null;
  confidence: number;
  reason: string;
  photoUrl: string;
}
