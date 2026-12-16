"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { useQuery } from "@tanstack/react-query";
import { Download, FileText, Headphones, Hourglass, KeyRound, ListTree, Loader2, Lock, MousePointerClick, PencilLine, RefreshCw, Search } from "lucide-react";
import api from "@/lib/axios";
import { useAuthStore } from "@/lib/store/authStore";
import { useUsers } from "@/hooks/useUsers";
import { useTeams } from "@/hooks/useTeams";
import { TimeSpentTable } from "@/components/activity/TimeSpentTable";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

/*
 * Activity → Timeline (ported from the Draw CRM, 2026-12-12): one person's Dubai day, everything in order — pages
 * opened and how long, recordings listened to, every save, delete and export, every change to a lead, sign-ins and
 * sign-outs. The Super Admin only (the server refuses anyone else; the sidebar shows the link to no one else).
 * Time spent (2026-12-16, from the Sales CRM): each person's active minutes by week, month or any range — the first
 * tab, for the same Super Admin.
 */
type Line = { at: string; kind: string; label: string; detail?: string; seconds?: number; target?: { type: string; id: string; name?: string } | null };
type Timeline = { day: string; lines: Line[]; totals: Record<string, number> };

const KINDS: Record<string, { label: string; icon: React.ElementType; tone: string }> = {
  page: { label: "Pages", icon: FileText, tone: "text-sky-500" },
  listen: { label: "Recordings", icon: Headphones, tone: "text-violet-500" },
  lead: { label: "Lead changes", icon: PencilLine, tone: "text-emerald-500" },
  action: { label: "Saves", icon: MousePointerClick, tone: "text-amber-500" },
  export: { label: "Exports", icon: Download, tone: "text-rose-500" },
  sign: { label: "Sign-ins", icon: KeyRound, tone: "text-muted-foreground" },
};
const ALL = "all";
const SHOWN = 1500;
type Tab = "time" | "timeline";
const TABS: { key: Tab; label: string; icon: React.ElementType }[] = [
  { key: "time", label: "Time spent", icon: Hourglass },
  { key: "timeline", label: "Timeline", icon: ListTree },
];
/** Time spent counts India days (2026-12-16). */
const indiaToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const dubaiToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date());
const clock = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dubai", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(iso));
const dur = (s?: number) => (s === undefined ? "" : s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`);

export default function ActivityPage() {
  const user = useAuthStore((s) => s.user);
  const superAdmin = !!(user?.role?.isSystemRole && user.role.roleName === "Super Admin");
  const [userId, setUserId] = useState("");
  const [day, setDay] = useState(dubaiToday);
  const [kind, setKind] = useState(ALL);
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<Tab>("time");
  // Time spent's filters (2026-12-16).
  const [search, setSearch] = useState("");
  const [teamId, setTeamId] = useState(ALL);
  const teams = useTeams({ status: "active", limit: 100 }, { enabled: superAdmin });

  // The Users list the Super Admin already reads (at most 100 a page on the server), by name.
  const people = useUsers({ limit: "100", sortBy: "name", sortOrder: "asc" });
  const tl = useQuery({
    queryKey: ["activity", "timeline", userId, day],
    queryFn: async () => (await api.get<{ data: Timeline }>("/activity/timeline", { params: { userId, day } })).data.data,
    enabled: superAdmin && tab === "timeline" && !!userId,
    refetchInterval: 60_000,
  });
  const lines = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (tl.data?.lines ?? []).filter((l) => (kind === ALL || l.kind === kind)
      && (!needle || `${l.label} ${l.detail ?? ""} ${l.target?.name ?? ""}`.toLowerCase().includes(needle)));
  }, [tl.data, kind, q]);
  const t = tl.data?.totals ?? {};
  const errorText = (tl.error as { response?: { data?: { message?: string } } } | null)?.response?.data?.message;

  if (!superAdmin) {
    return (
      <Card className="mx-auto mt-10 flex max-w-md flex-col items-center gap-3 p-8 text-center">
        <Lock className="h-8 w-8 text-amber-500" />
        <p className="text-sm font-medium text-foreground">Only a Super Admin sees the activity log</p>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-6 pb-6">
      <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10">
            <ListTree className="h-5 w-5 text-primary" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-foreground">Activity</h1>
            <p className="text-sm text-muted-foreground">
              {tab === "time"
                ? "Each person's active time in the CRM by week, month or any range (India time)"
                : "One person's day, everything they did in the CRM — pages, recordings, saves, exports, lead changes and sign-ins (Dubai time)"}
            </p>
          </div>
        </div>
        {tab === "timeline" && <div className="flex items-center gap-2">
          {tl.isFetching && !tl.isLoading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          <Button variant="outline" size="sm" className="gap-2" disabled={!userId} onClick={() => tl.refetch()}>
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </Button>
        </div>}
      </motion.div>

      {/* ── Tabs (2026-12-16) ── */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex w-fit rounded-lg border border-border/60 bg-muted/40 p-0.5">
          {TABS.map((tb) => (
            <button
              key={tb.key}
              type="button"
              onClick={() => setTab(tb.key)}
              aria-pressed={tab === tb.key}
              className={cn(
                "flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                tab === tb.key ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
              )}
            >
              <tb.icon className="h-4 w-4" /> {tb.label}
            </button>
          ))}
        </div>
        {tab === "time" && (
          <>
            <div className="relative w-full sm:w-52">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or email" className="h-9 pl-8" />
            </div>
            <Select value={teamId} onValueChange={setTeamId}>
              <SelectTrigger className="h-9 w-full sm:w-48"><SelectValue placeholder="All teams" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All teams</SelectItem>
                {(teams.data?.data ?? []).map((t) => <SelectItem key={t._id} value={t._id}>{t.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </>
        )}
      </div>

      {tab === "time" ? (
        <TimeSpentTable
          today={indiaToday()}
          search={search.trim() || undefined}
          teamId={teamId === ALL ? undefined : teamId}
          enabled={superAdmin}
          onClearFilters={() => { setSearch(""); setTeamId(ALL); }}
        />
      ) : <>
      <div className="flex flex-wrap items-center gap-2">
        <Select value={userId} onValueChange={setUserId}>
          <SelectTrigger className="h-9 w-full sm:w-64"><SelectValue placeholder={people.isLoading ? "Loading people…" : "Pick a person"} /></SelectTrigger>
          <SelectContent>
            {(people.data?.data ?? []).map((p) => (
              <SelectItem key={p._id} value={p._id}>{p.name}{p.status === "inactive" ? " (inactive)" : ""}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input type="date" value={day} max={dubaiToday()} onChange={(e) => e.target.value && setDay(e.target.value)} className="h-9 w-full dark:[color-scheme:dark] sm:w-40" />
        <Select value={kind} onValueChange={setKind}>
          <SelectTrigger className="h-9 w-full sm:w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Everything</SelectItem>
            {Object.entries(KINDS).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="relative w-full sm:w-56">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Lead, page or action" className="h-9 pl-8" />
        </div>
      </div>

      {!userId ? (
        <Card className="flex flex-col items-center gap-2 p-10 text-center">
          <Search className="h-8 w-8 text-primary" />
          <p className="text-sm font-medium text-foreground">Pick a person</p>
          <p className="text-xs text-muted-foreground">Their day, everything they did in the CRM: pages, recordings, saves, exports, lead changes and sign-ins.</p>
        </Card>
      ) : tl.isLoading ? (
        <Card className="space-y-3 p-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-8 w-full" />)}</Card>
      ) : tl.isError ? (
        <Card className="flex flex-col items-center gap-3 p-6 text-center text-sm text-muted-foreground">
          {errorText ?? "The timeline didn't load. Try again in a moment."}
          <Button variant="outline" size="sm" onClick={() => tl.refetch()}>Try again</Button>
        </Card>
      ) : (
        <>
          <div className="flex flex-wrap gap-2 text-xs">
            {Object.entries(KINDS).map(([k, v]) => (
              <Badge key={k} variant="outline" className="gap-1.5"><v.icon className={cn("h-3.5 w-3.5", v.tone)} />{v.label} {t[k] ?? 0}</Badge>
            ))}
            <Badge variant="secondary">On pages {dur(t.pageSeconds ?? 0)}</Badge>
            <Badge variant="secondary">Listening {dur(t.listenSeconds ?? 0)}</Badge>
          </div>
          {!lines.length ? (
            <Card className="flex flex-col items-center gap-2 p-10 text-center">
              <FileText className="h-8 w-8 text-muted-foreground" />
              <p className="text-sm font-medium text-foreground">Nothing that day</p>
              <p className="text-xs text-muted-foreground">No pages, recordings or changes for this person on this day{kind !== ALL || q ? " with these filters" : ""}.</p>
            </Card>
          ) : (
            <Card className="overflow-hidden border-border/50">
              <ol className="divide-y divide-border/50">
                {lines.slice(0, SHOWN).map((l, i) => {
                  const k = KINDS[l.kind] ?? KINDS.action!;
                  return (
                    <motion.li key={`${l.at}-${i}`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: Math.min(i, 20) * 0.015 }} className="flex items-start gap-3 px-4 py-2.5 text-sm">
                      <span className="w-16 shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{clock(l.at)}</span>
                      <k.icon className={cn("mt-0.5 h-4 w-4 shrink-0", k.tone)} />
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-foreground">
                          {l.label}
                          {l.target?.type === "lead" && (
                            <> · <Link href={`/leads/${l.target.id}`} className="text-primary hover:underline">{l.target.name || "the lead"}</Link></>
                          )}
                          {l.target?.type === "call" && (
                            <> · <Link href={`/calls/${l.target.id}`} className="text-primary hover:underline">the call</Link></>
                          )}
                        </p>
                        {(l.detail || l.seconds !== undefined) && (
                          <p className="text-xs text-muted-foreground">{[l.kind === "lead" ? "" : l.detail, l.seconds !== undefined ? (l.kind === "listen" ? `listened ${dur(l.seconds)}` : `on screen ${dur(l.seconds)}`) : ""].filter(Boolean).join(" · ")}</p>
                        )}
                      </div>
                    </motion.li>
                  );
                })}
              </ol>
            </Card>
          )}
          {lines.length > SHOWN && <p className="text-xs text-muted-foreground">Showing the first 1,500 — narrow it with the filters.</p>}
        </>
      )}
      </>}
    </div>
  );
}
