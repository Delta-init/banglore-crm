/** GET /activity/time-spent — active time per person over a range of India days (2026-12-16, from the Sales CRM). */
export interface TimeSpentFilters {
  from: string;
  to: string;
  teamId?: string;
  search?: string;
}

export interface TimeSpentPerson {
  id: string;
  name: string;
  email: string;
  role: string;
  superAdmin: boolean;
  teams: string[];
  totalMinutes: number;
  daysActive: number;
  /** Active minutes per day ("YYYY-MM-DD"), only the days with any. */
  perDay: Record<string, number>;
}

export interface TimeSpentResponse {
  from: string;
  to: string;
  timezone: string;
  items: TimeSpentPerson[];
  totalMinutes: number;
}
