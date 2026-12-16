import { keepPreviousData, useQuery } from "@tanstack/react-query";
import api from "@/lib/axios";
import type { ApiResponse } from "@/types";
import type { TimeSpentFilters, TimeSpentResponse } from "@/types/activity";

export const ACTIVITY_KEY = ["activity"] as const;

/** The Time spent tab: active minutes per person over a week, a month or any range (2026-12-16, from the Sales CRM). */
export const useTimeSpent = (filters: TimeSpentFilters, enabled = true) =>
  useQuery({
    queryKey: [...ACTIVITY_KEY, "time-spent", filters],
    enabled,
    queryFn: async () => {
      const params: Record<string, string> = { from: filters.from, to: filters.to };
      if (filters.teamId) params.teamId = filters.teamId;
      if (filters.search) params.search = filters.search;
      return (await api.get<ApiResponse<TimeSpentResponse>>("/activity/time-spent", { params })).data.data!;
    },
    placeholderData: keepPreviousData,
  });
