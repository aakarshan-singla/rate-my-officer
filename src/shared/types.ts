// Types shared by the server and the browser client.

export const DIMENSION_NAMES = ['integrity', 'responsiveness', 'competence', 'timeliness', 'courtesy'] as const;
export type Dimension = (typeof DIMENSION_NAMES)[number];
export type Ratings = Record<Dimension, number>;

export type Role = 'citizen' | 'official' | 'moderator';
export type ReviewStatus = 'published' | 'under_review' | 'removed';
export type Band = 'Commendable' | 'Meets expectations' | 'Needs improvement' | 'Insufficient data';

export interface Department {
  id: number;
  name: string;
  jurisdiction: string;
}

export interface PublicOfficial {
  id: number;
  name: string;
  designation: string;
  grade: string | null;
  office: string;
  department: string;
  jurisdiction: string;
  claimed: boolean;
}

export interface OfficialStats {
  id: number;
  reviewCount: number;
  effectiveReviews: number;
  rated: boolean;
  score: number | null;
  rawAverage: number | null;
  dimensions: Ratings | null;
  confidence: number;
}

export interface OfficialSummary extends PublicOfficial {
  score: number | null;
  reviewCount: number;
}

export interface PublicReview extends Ratings {
  id: number;
  service_type: string;
  interaction_date: string;
  body: string;
  created_at: string;
  verified: boolean;
  response: string | null;
  response_at: string | null;
}

export interface OfficialProfile {
  official: PublicOfficial;
  stats: OfficialStats;
  reviews: PublicReview[];
}

export interface ReviewInput extends Ratings {
  service_type: string;
  service_ref?: string;
  interaction_date: string;
  body: string;
}

export interface ReviewCreated {
  id: number;
  status: ReviewStatus;
  notice: string | null;
}

export interface PromotionEntry extends OfficialSummary {
  confidence: number;
  band: Band;
  percentile: number | null;
}

export interface PromotionReport {
  department: Department;
  note: string;
  grades: { grade: string; officials: PromotionEntry[] }[];
}

export interface ApiError {
  error: string;
  errors?: string[];
}
