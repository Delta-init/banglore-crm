"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, MessageCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogHeader, ResponsiveDialogTitle } from "@/components/ui/responsive-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/lib/toast";
import { Composer, Thread, WA_GREEN } from "@/components/whatsapp/waUi";
import { ForwardDialog } from "@/components/whatsapp/ForwardDialog";
import { errMsg, useLeadWhatsApp, useWhatsAppSend, useWhatsAppStatus, type WAMessage } from "@/hooks/useWhatsApp";

/**
 * The lead page's WhatsApp (2026-10-27, as CS Portal's student card): their chats you may read — yours, and for
 * a team leader, the Sales Manager or a Super Admin their people's — and, when your WhatsApp is linked, a box to
 * message them on one of the numbers on their record.
 */
export function LeadWhatsAppCard({ leadId, popup }: {
  leadId: string;
  /** Only the big window, opened from elsewhere (the Leads table's Chat button, 2026-12-13); no card. */
  popup?: { open: boolean; onOpenChange: (open: boolean) => void; title?: string };
}) {
  const { data, isLoading } = useLeadWhatsApp(popup && !popup.open ? "" : leadId);
  const send = useWhatsAppSend();
  const [number, setNumber] = useState("");
  // On each message of your own chat with them, as on the WhatsApp page (2026-12-13): reply, and forward when your
  // WhatsApp is linked.
  const shown = !popup || popup.open;
  const { data: st } = useWhatsAppStatus(shown);
  const [forwarding, setForwarding] = useState<WAMessage | null>(null);
  const [replying, setReplying] = useState<WAMessage | null>(null);
  useEffect(() => { if (!number && data?.numbers?.length) setNumber(data.numbers[0]!); }, [data?.numbers, number]);
  if (!data && !popup) return null;
  const threads = data?.threads ?? [];
  const mine = threads.filter((t) => t.ownerId === data?.me);
  const others = threads.filter((t) => t.ownerId !== data?.me);
  if (!popup && !threads.length && !data?.canLink) return null;   // nothing to read, and not someone who could write

  // A reply goes as a quote of the message picked; the bar closes once it is sent.
  const replyTo = replying?.id;
  const sendText = async (text: string) => {
    try { await send.text.mutateAsync({ chat: number, text, ...(replyTo ? { replyTo } : {}) }); setReplying(null); } catch (e) { toast.error(errMsg(e, "Not sent")); throw e; }
  };
  const sendFile = async (file: File, caption: string, voice = false) => {
    try { await send.file.mutateAsync({ chat: number, file, caption, voice, ...(replyTo ? { replyTo } : {}) }); setReplying(null); } catch (e) { toast.error(errMsg(e, "Not sent")); throw e; }
  };
  const myActions = {
    onReply: data?.canSend ? setReplying : undefined,
    onForward: st?.me?.status === "connected" ? setForwarding : undefined,
  };
  const myMessages = mine.flatMap((t) => t.messages).sort((a, b) => String(a.at).localeCompare(String(b.at)));

  const body = (large: boolean) => !data ? null : (
    <>
      {data.canLink && (
        <>
          <Thread messages={myMessages} className={large ? "h-[42dvh] md:h-[55vh]" : "max-h-96 min-h-32"} empty={data.linked ? "No messages with them yet" : "Your WhatsApp is not linked"} {...myActions} />
          {data.canSend && data.numbers.length > 0 && (
            <>
              {data.numbers.length > 1 && (
                <div className="flex items-center gap-2 border-t px-3 py-2 text-sm">
                  <span className="text-muted-foreground">To</span>
                  <Select value={number} onValueChange={setNumber}>
                    <SelectTrigger className="h-8 w-56"><SelectValue /></SelectTrigger>
                    <SelectContent>{data.numbers.map((n) => <SelectItem key={n} value={n}>+{n}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              )}
              <Composer onSendText={sendText} onSendFile={sendFile} placeholder={`Message +${number}`}
                replying={replying} onCancelReply={() => setReplying(null)} />
            </>
          )}
          {data.canSend && data.numbers.length === 0 && <p className="border-t p-3 text-center text-xs text-muted-foreground">No phone number on their record</p>}
          {!data.linked && (
            <p className="border-t p-3 text-center text-xs text-muted-foreground">
              <Link href="/whatsapp" className="text-primary hover:underline">Link your WhatsApp</Link> to message them from here
            </p>
          )}
        </>
      )}
      {others.map((t) => (
        <div key={`${t.ownerId}|${t.chat}`} className="border-t">
          <p className="bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground">{t.ownerName}&apos;s WhatsApp{t.phone ? ` · +${t.phone}` : ""} — read only</p>
          <Thread messages={t.messages} className={large ? "h-[36dvh] md:h-[45vh]" : "max-h-80"} />
        </div>
      ))}
    </>
  );

  if (popup) {
    const empty = !!data && !(data.threads?.length) && !data.canLink;
    return (
      // On a phone a drawer from the bottom, the message box at its foot; on a computer a big window.
      <>
      <ResponsiveDialog open={popup.open} onOpenChange={popup.onOpenChange}>
        <ResponsiveDialogContent desktopClassName="flex max-h-[92vh] max-w-3xl flex-col gap-0 overflow-hidden p-0">
          <ResponsiveDialogHeader className="border-b px-4 py-3 pr-12">
            <ResponsiveDialogTitle className="flex items-center gap-2 text-base"><MessageCircle className="h-4 w-4" style={{ color: WA_GREEN }} />{popup.title ? `${popup.title} · WhatsApp` : "WhatsApp"}</ResponsiveDialogTitle>
          </ResponsiveDialogHeader>
          <div className="min-h-0 flex-1 md:overflow-y-auto">
            {!data
              ? <p className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground">{isLoading ? <><Loader2 className="h-4 w-4 animate-spin" />Loading the chat…</> : "Couldn't load this lead's WhatsApp"}</p>
              : empty
                ? <p className="p-10 text-center text-sm text-muted-foreground">No WhatsApp chat with this lead that you can read. <Link href="/whatsapp" className="text-primary hover:underline">Open WhatsApp</Link></p>
                : body(true)}
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
      <ForwardDialog message={forwarding} myId={st?.me?.id ?? ""} onClose={() => setForwarding(null)} />
      </>
    );
  }

  return (
    <Card className="overflow-hidden border-border/50">
      <CardHeader className="border-b pb-3">
        <CardTitle className="flex items-center justify-between gap-2 text-base">
          <span className="flex items-center gap-2"><MessageCircle className="h-4 w-4" style={{ color: WA_GREEN }} />WhatsApp</span>
          <Link href="/whatsapp" className="text-xs font-normal text-primary hover:underline">All chats</Link>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {body(false)}
      </CardContent>
      <ForwardDialog message={forwarding} myId={st?.me?.id ?? ""} onClose={() => setForwarding(null)} />
    </Card>
  );
}
