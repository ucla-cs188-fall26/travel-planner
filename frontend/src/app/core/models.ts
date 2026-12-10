import { z } from 'zod';
import { isValidActiveHours } from './time';

// Destination-local time with no timezone
const LocalDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/);
const ClockTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);

export const ActiveHoursSchema = z.object({
  start: ClockTime,
  end: ClockTime,
}).refine(h => isValidActiveHours(h.start, h.end), {
  message: 'Bedtime must be after wake-up time, or between 12:00 AM and 3:00 AM (next day).',
});

//Real world location tagged with a stop
export const PlaceSchema = z.object({
  name: z.string(),
  placeId: z.string().optional(),   
  lat: z.number().optional(),
  lng: z.number().optional(),
  address: z.string().optional(),
});

//Metadata attached to auto-scheduled public transit blocks
export const TransitInfoSchema = z.object({
  fromStopId: z.string(),
  toStopId: z.string(),
  mode: z.enum(['WALK', 'TRANSIT', 'DRIVE', 'BICYCLE']).default('TRANSIT'),
  durationMinutes: z.number().int().nonnegative(),
  bufferMinutes: z.number().int().nonnegative().default(10),
  distanceMeters: z.number().int().nonnegative().optional(),
  walkMinutes: z.number().int().nonnegative().optional(),
  summary: z.string().optional(),
});

//Itinerary item shown on the calendar and map
export const StopSchema = z.object({
  id: z.string(),
  day: z.number().int().min(1),
  title: z.string(),
  start: LocalDateTime,
  end: LocalDateTime,
  place: PlaceSchema,
  category: z.enum(['food', 'sight', 'activity', 'transit', 'lodging', 'free']).default('sight'),
  locked: z.boolean().default(false), // anchors
  priceRange: z.string().optional(),  
  sourceUrl: z.string().url().optional(),
  notes: z.string().optional(),
  transit: TransitInfoSchema.optional(),
});

//saved travel preferences of user in profile
export const PreferencesSchema = z.object({
  budgetPerDay: z.number().optional(),
  activeHours: ActiveHoursSchema.optional(),
  interests: z.array(z.string()).default([]),
  dietary: z.array(z.string()).default([]),
  activityLevel: z.enum(['low', 'medium', 'high']).optional(),
  pace: z.enum(['relaxed', 'balanced', 'packed']).optional(),
  hotelBudgetPerNight: z.number().optional(),
  maxTravelMinutes: z.number().int().optional(),
});

// Returns true if the user has explicitly saved Profile preferences (backward compatible with older accounts)
export function hasSavedPreferences(userDoc: Record<string, unknown> | null | undefined): boolean {
  if (!userDoc) return false;
  if (userDoc['preferencesSaved'] === true) return true;
  const p = userDoc['preferences'] as Partial<Preferences> | undefined;
  if (!p) return false;
  return !!(
    p.activeHours
    || p.pace
    || p.activityLevel
    || p.budgetPerDay != null
    || p.hotelBudgetPerNight != null
    || p.maxTravelMinutes != null
    || (p.interests?.length ?? 0) > 0
    || (p.dietary?.length ?? 0) > 0
  );
}

//entire trip layout
export const TripSchema = z.object({
  id: z.string(),
  name: z.string(),
  ownerId: z.string(),
  memberIds: z.array(z.string()).default([]),
  startDate: z.string(),
  endDate: z.string(),
  status: z.enum(['gathering', 'ready', 'planned']).default('gathering'),
  details: z.record(z.string(), z.any()).default({}),
  anchors: z.array(z.string()).default([]),
  overrides: PreferencesSchema.extend({
    interests: z.array(z.string()).optional(),
    dietary: z.array(z.string()).optional(),
  }).partial().default({}),
  budgetEditedBy: z.object({ uid: z.string(), name: z.string(), photoURL: z.string().nullish() }).nullish(),
  stops: z.array(StopSchema).default([]),
});

//follow-up question layout from LLM
export const QuestionSchema = z.object({
  id: z.string(),
  field: z.string(),
  type: z.enum(['single_choice', 'multi_choice', 'text', 'date_range', 'number_range']),
  prompt: z.string(),
  options: z.array(z.string()).optional(),
});

//Preferences trade-off layout for comparison between options
export const ComparisonOptionSchema = z.object({
  id: z.string(),
  title: z.string(),
  cost: z.string(),
  travelTime: z.string(),
  location: z.string(),
  suits: z.array(z.string()),          //names of members this option fits perfectly
  sourceUrl: z.string().url().optional(),
});

export const ComparisonSchema = z.object({
  id: z.string(),
  prompt: z.string(), //decision being asked
  options: z.tuple([ComparisonOptionSchema, ComparisonOptionSchema]), //pairwise
});

//LLM response to answers from POST /api/chat
export const PlaceSuggestionSchema = z.object({
  id: z.string(), title: z.string(), place: PlaceSchema, reason: z.string(),
  durationMinutes: z.number().int().min(15).max(720), costCents: z.number().int().nonnegative(),
  sourceUrl: z.string().nullish(),
  verification: z.enum(['verified', 'hours_unconfirmed', 'price_unconfirmed', 'unconfirmed']).nullish(),
});

export const HotelTravelSchema = z.object({
  anchor: z.string(), minutes: z.number().int().nonnegative(), mode: z.enum(['WALK', 'TRANSIT', 'DRIVE', 'BICYCLE']),
});

export const HotelSuggestionSchema = z.object({
  id: z.string(), name: z.string(), place: PlaceSchema, area: z.string().default(''), reason: z.string(),
  nightlyCostCents: z.number().int().nonnegative(), travel: z.array(HotelTravelSchema).default([]),
  longestTravelMinutes: z.number().int().nullish(), overBudget: z.boolean().default(false),
  overTravel: z.boolean().default(false),
});

export const ChatResponseSchema = z.object({
  status: z.enum(['gathering', 'ready']),
  reply: z.string(),
  question: QuestionSchema.nullish(),
  extracted: z.record(z.string(), z.any()).default({}),
  comparison: ComparisonSchema.nullish(),
  itinerary: z.array(StopSchema).nullish(),
  warnings: z.array(z.string()).default([]),
  suggestions: z.array(PlaceSuggestionSchema).optional(),
  proposalId: z.string().nullish(),
  canSkipSuggestions: z.boolean().optional(),
  hotels: z.array(HotelSuggestionSchema).optional(),
  hotelProposalId: z.string().nullish(),
});

//changes to calendar in the view
export const EditDiffSchema = z.object({
  stopId: z.string(),
  from: z.object({ start: LocalDateTime, end: LocalDateTime }),
  to: z.object({ start: LocalDateTime, end: LocalDateTime }),
});

//POST /api/itinerary/change return
export const ChangeResponseSchema = z.object({
  summary: z.string(),
  changes: z.array(StopSchema),        // full updated stops
  warnings: z.array(z.string()).default([]),
});

//generated types from schema
export type Place = z.infer<typeof PlaceSchema>;
export type TransitInfo = z.infer<typeof TransitInfoSchema>;
export type Stop = z.infer<typeof StopSchema>;
export const isAutoTransit = (stop: Stop) => stop.category === 'transit' && (!!stop.transit || stop.id.startsWith('transit:'));
export type Preferences = z.infer<typeof PreferencesSchema>;
export type Trip = z.infer<typeof TripSchema>;
export type Question = z.infer<typeof QuestionSchema>;
export type Comparison = z.infer<typeof ComparisonSchema>;
export type ChatResponse = z.infer<typeof ChatResponseSchema>;
export type EditDiff = z.infer<typeof EditDiffSchema>;
export type ChangeResponse = z.infer<typeof ChangeResponseSchema>;
export type PlaceSuggestion = z.infer<typeof PlaceSuggestionSchema>;
export interface SuggestionDecision { proposalId: string; action: 'accept' | 'skip'; acceptedIds: string[]; }
export type HotelSuggestion = z.infer<typeof HotelSuggestionSchema>;
export interface HotelRequest {
  budgetPerNight: number | null;
  maxTravelMinutes: number | null;
  area: string;
  style: 'any' | 'hotel' | 'boutique' | 'hostel' | 'apartment' | 'resort';
  notes: string;
}
export interface HotelDecision { proposalId: string; hotelId: string; }
export interface Hotel { id: string; name: string; place: Place; area?: string; nightlyCostCents?: number; booked?: boolean; }

//a singular chat bubble in the application
export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  question?: Question | null;
  comparison?: Comparison | null;
  suggestions?: PlaceSuggestion[];
  proposalId?: string | null;
  canSkipSuggestions?: boolean;
  hotels?: HotelSuggestion[];
  hotelProposalId?: string | null;
  createdAt: number;
}

//Evaluated and combined group preferences
export interface GroupPreferences {
  members: { uid: string; name: string; preferences: Preferences }[];
  merged: Preferences;
  conflicts: { field: string; message: string }[];
}
