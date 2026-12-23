"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import api from "@/lib/axios";
import { apiBase } from "@/lib/demo";
import { useAuthStore } from "@/lib/store/authStore";
import type { LoginFormValues } from "@/lib/validations/authSchema";
import type { ApiResponse, LoginResponse } from "@/types";
import { flushActivityNow } from "@/hooks/useActivityTracker";

export const useLogin = () => {
  const { setAuth } = useAuthStore();
  const router = useRouter();

  return useMutation({
    mutationFn: async (data: LoginFormValues) => {
      const response = await api.post<ApiResponse<LoginResponse>>(
        "/auth/login",
        data,
      );
      return response.data.data!;
    },
    onSuccess: (data) => {
      setAuth(data.user, data.accessToken, data.refreshToken);
      toast.success("Welcome back!", {
        description: `Logged in as ${data.user.name}`,
      });
      router.push("/dashboard");
    },
    onError: (error: unknown) => {
      const message =
        (error as { response?: { data?: { message?: string } } })?.response
          ?.data?.message ?? "Login failed. Please check your credentials.";
      toast.error(message);
    },
  });
};

export const useLogout = () => {
  const { clearAuth } = useAuthStore();
  const router = useRouter();
  const queryClient = useQueryClient();

  return () => {
    // "Signed out" in the activity log, and the pages still queued, while the token is still here (2026-12-12). Not
    // while impersonating — the server ignores it then too. Never holds up signing out.
    if (!useAuthStore.getState().isImpersonating) {
      flushActivityNow();
      // The token, and the live CRM or the demo it is for, read now: the request's interceptor runs after the tokens
      // below are already gone.
      const token = typeof window !== "undefined" ? localStorage.getItem("accessToken") : null;
      if (token) void api.post("/auth/logout", undefined, { baseURL: apiBase(), headers: { Authorization: `Bearer ${token}` } }).catch(() => undefined);
    }
    // clearAuth();
    toast.success("Logged out successfully");
    if (typeof window !== "undefined") {
      localStorage.removeItem("crm-auth");
      localStorage.removeItem("accessToken");
      localStorage.removeItem("refreshToken");
      queryClient.clear();
      
    }

    router.push("/login");
  };
};
