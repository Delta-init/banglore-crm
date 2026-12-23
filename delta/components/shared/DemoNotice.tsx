"use client";
import { useEffect, useState } from "react";
import { inDemo } from "@/lib/demo";

/** Shown on every page of the demo (lib/demo.ts), so made-up figures are never taken for real ones. */
export function DemoNotice() {
  const [demo, setDemo] = useState(false);
  useEffect(() => setDemo(inDemo()), []);
  if (!demo) return null;
  return (
    <div role="status" className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-center text-xs font-medium text-amber-800 dark:text-amber-300">
      Demo: everything here is made up. Change anything you like; it starts afresh each day.
    </div>
  );
}
