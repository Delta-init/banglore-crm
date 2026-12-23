"use client";
import { useEffect, useState } from "react";
import Script from "next/script";
import { inDemo } from "@/lib/demo";

/** Root's overlay for the office TVs — a real one, so never on a demo visitor's leaderboard (lib/demo.ts). */
export function TvOverlay({ src }: { src: string }) {
  const [show, setShow] = useState(false);
  useEffect(() => setShow(!inDemo()), []);
  return show ? <Script src={src} strategy="afterInteractive" /> : null;
}
